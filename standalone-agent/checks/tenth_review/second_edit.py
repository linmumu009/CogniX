"""Follow-up on a common failed first edit, with its own seal and shareable receipts.
This module never imports the grader. The primary campaign must be closed before collection.
"""
from __future__ import annotations
from argparse import ArgumentParser
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from checks.engineering.ledger import check, text_hash
from checks.tenth.ledger import locked, MAIN, Paired, call_id, load, save
from checks.tenth.sources import tree
from checks.tenth.tickets import steps
from discovery.record import digest
from engineering.bridge import Book, safe
from engineering.workspace import patch, revision
from integrated_agent.controller import POLICIES, Session
from integrated_agent.storage import Copy
from integrated_agent.runtime import Runtime
from .account import HERE, records, account, publish, cost, inspect_call

ROOT = MAIN.parent / "tenth-second-edit"
SEAL = HERE / "second_seal.json"
FROZEN = HERE / "second_receipts.json"
# Two actual failed candidates, then all distinct successful *public* one-stage
# multiple-edit cases from the independent controller where an omission fails.
SOURCES = (
    ("b02-932d0c1-no-opening", None),
    ("b32-5c8f6e6-no-opening", None),
    ("b01-4e126a7-independent", 1),
    ("b03-e31ee01-independent", 1),
    ("b04-228409f-independent", 1),
    ("b13-6522f86-independent", 2),
    ("b14-cdd37e4-independent", 2),
    ("b17-5f3ca13-independent", 0),
)
ARMS = ("independent", "no-refresh", "no-compact", "no-repair")


def order():
    result = []
    for rep in range(2):
        sources = SOURCES if not rep else tuple(reversed(SOURCES))
        for i, (origin, omit) in enumerate(sources):
            block = rep * len(sources) + i + 1
            h = origin.split("-")[1]
            for j in range(len(ARMS)):
                arm = ARMS[(j + i + rep) % len(ARMS)]
                result.append(
                    dict(
                        block=block,
                        rep=rep + 1,
                        h=h,
                        origin=origin,
                        omit=omit,
                        arm=arm,
                        key=f"r{block:02}-{h}-{arm}",
                    )
                )
    return result


def contract():
    main = locked()
    ledger = account()
    spent = ledger["physical"]
    files = {
        p.name: text_hash(p)
        for p in [
            Path(__file__),
            HERE / "SECOND-EDIT.md",
            HERE / "account.py",
            HERE / "second_review.py",
        ]
    }
    return dict(
        primary=digest(main),
        archive=ledger["archive"],
        files=files,
        connection=main["connection"],
        schedule=order(),
        proposals=2,
        call_cap=max(0, min(96, main["call_cap"] - spent["calls"])),
        token_stop=max(0, min(390000, main["token_stop"] - spent["total_tokens"])),
    )


def seed(spec, row):
    h = spec["h"]
    check(spec["origin"] == row["trial"]["key"] and row["trial"]["h"] == h, "wrong parent")
    before = tree(h)
    for s in row["stages"][:-1]:
        for a in s["actions"]:
            if a["plan"].get("op") == "apply" and a["status"] != "rejected":
                before = patch(before, a["plan"]["edits"])
        check(revision(before) == s["version"], "prior revision mismatch")
    s = row["stages"][-1]
    check(s["base"] == revision(before) and s["authority"] == steps(h)[-1].binding(), "wrong scope")
    k = next(
        i
        for i, a in enumerate(s["actions"])
        if a["plan"].get("op") == "apply" and a["status"] != "rejected"
    )
    edits = s["actions"][k]["plan"]["edits"]
    omit = spec["omit"]
    if omit is not None:
        check(
            len(row["stages"]) == 1 and s["ready"] and len(edits) > 1 and 0 <= omit < len(edits),
            "invalid omission",
        )
        edits = edits[:omit] + edits[omit + 1 :]
        expected = None
    else:
        expected = next(a["response"] for a in s["actions"][k:] if a["status"] == "failed")
    return before, dict(op="apply", edits=edits), expected


def execute(spec, parent, source, rt):
    h = spec["h"]
    first = tree(h)
    before, plan, expected = seed(spec, parent)
    with TemporaryDirectory(prefix="second-") as d:
        copy = Copy(Path(d), first)
        if first != before:
            copy.begin(before, steps(h)[0].binding())
        session = Session(
            copy, steps(h)[-1], rt, source, spec["key"], 2, policy=POLICIES[spec["arm"]]
        )
        ids = list(dict.fromkeys(e["file"] for e in plan["edits"]))[:4]
        check(session.invoke(dict(op="read", files=ids))["status"] == "read", "invalid prefix")
        outcome = session.invoke(plan)
        check(
            outcome["status"] == "failed" and not outcome.get("green"), "initial failure required"
        )
        check(
            expected == digest(outcome) if expected else bool(outcome.get("failed")),
            "wrong failure",
        )
        stage = session.play()
        copy.finish()
        delta = {p: c for p, c in copy.current.items() if first[p] != c}
        return dict(trial=spec, stages=[stage], io=copy.log, delta=delta)


def collect():
    check(not FROZEN.exists(), "campaign closed")
    cfg = contract()
    publish(SEAL, cfg)
    locked(True)
    book = Book(ROOT, cfg, cfg["call_cap"])
    paired = Paired(book)
    rt = Runtime()
    parents = {r["trial"]["key"]: r for r in records()}
    stalled = 0
    for spec in order():
        paired.start(SimpleNamespace(**spec))
        path = ROOT / (spec["key"] + ".json")
        if path.exists():
            row = load(path)
            check(row["trial"] == spec and row["contract"] == book.contract, "changed trace")
            paired.absorb(row)
            if row["stages"][0]["error"] == "allowance":
                break
            continue
        if book.count >= book.cap or book.tokens >= book.stop:
            break
        row = execute(spec, parents[spec["origin"]], paired, rt)
        check(safe(row), "unsafe receipt")
        row["contract"] = book.contract
        save(path, row)
        err = row["stages"][0]["error"]
        print(spec["key"], book.count, book.tokens, err or "submitted", flush=True)
        if paired.paused:
            break
        stalled = (
            stalled + 1
            if err in ("transport", "unresolved", "timeout", "bridge") or err.startswith("http-")
            else 0
        )
        check(stalled < 3, "check provider")
    print("second edit", book.count, book.tokens, flush=True)


def audit(rows, cfg):
    check(rows and len(rows) <= len(order()), "empty or excessive run")
    physical = {}
    shared = {}
    code = digest(cfg)
    slots = 0
    total = 0
    for ix, (spec, r) in enumerate(zip(order(), rows)):
        check(r["trial"] == spec and r["contract"] == code and safe(r), "wrong follow-up")
        (s,) = r["stages"]
        check(len(s["calls"]) <= 2 and len(s["actions"]) <= 9, "follow-up cap")
        for j, c in enumerate(s["calls"]):
            if c["reply"].get("error") == "allowance":
                check(
                    ix + 1 == len(rows)
                    and j == len(s["calls"]) - 1
                    and (slots >= cfg["call_cap"] or total >= cfg["token_stop"]),
                    "early stop",
                )
                continue
            inspect_call(c, code)
            d = c["debit"]
            tag = (spec["block"], d["stage"], d["turn"], d["request"])
            check(d["turn"] == j and d["stage"] == steps(spec["h"])[-1].update, "shifted request")
            key = call_id(c)
            raw = {k: c[k] for k in ("debit", "reply", "us")}
            if c["shared"]:
                check(shared.get(tag) == key and physical[key] == raw, "unmatched shared request")
            else:
                check(
                    key not in physical and d["run"] == spec["key"] and tag not in shared,
                    "duplicate charge",
                )
                check(slots < cfg["call_cap"] and total < cfg["token_stop"], "late charge")
                slots += 1
                total += c["reply"].get("total_tokens", 0)
                physical[key] = raw
                shared[tag] = key
    check(
        len(rows) == len(order()) or slots >= cfg["call_cap"] or total >= cfg["token_stop"],
        "incomplete",
    )
    return physical


def freeze():
    cfg = contract()
    publish(SEAL, cfg)
    rows = [
        load(ROOT / (t["key"] + ".json"))
        for t in order()
        if (ROOT / (t["key"] + ".json")).is_file()
    ]
    physical = audit(rows, cfg)
    for suffix in ("debit", "reply"):
        files = {p.stem: load(p) for p in (ROOT / "calls").glob("*." + suffix)}
        values = {k: r["debit"] if suffix == "debit" else r for k, r in physical.items()}
        check(files == values, "unresolved or missing record")
    publish(FROZEN, rows, True)
    print(len(rows), "paths", cost(physical.values()))


if __name__ == "__main__":
    p = ArgumentParser()
    p.add_argument("job", choices=["seal", "collect", "freeze"])
    p.add_argument("--cognix", action="store_true")
    args = p.parse_args()
    if args.job == "seal":
        data = contract()
        check(not ROOT.exists() and not FROZEN.exists() and safe(data), "already started")
        publish(SEAL, data, True)
        print("second edit", data["call_cap"], data["token_stop"], digest(data))
    elif args.job == "collect":
        if not args.cognix:
            p.error("--cognix required for live experiments")
        collect()
    else:
        freeze()
