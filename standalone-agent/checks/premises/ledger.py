"""Bind requests and decisions. Never replace a paid attempt on resume."""

from __future__ import annotations
from checks.authority.ledger import locked as previously
from checks.engineering.ledger import check, write_json, text_hash
from checks.responsibility.ledger import audit, binding
from comparison.broker import load, save
from discovery.record import digest, encode
from decision_agent.model import parse_json
from engineering.bridge import Book, safe
from . import campaign
from .tasks import HOME, HERE

RUN = HOME / "runs" / "premises-v1"
BLOCKS = RUN / "blocks"
SEAL = HERE / "seal.json"
RECEIPTS = HERE / "receipts.jsonl"
CAP = 168
STOP = 600_000


def contract():
    previous = previously()
    paths = [p for f in (HERE, HOME / "premise_agent") for p in f.glob("*.py")]
    paths += [
        HOME / s
        for s in (
            "tests/test_premises.py",
            "checks/authority/seal.json",
            "checks/green_review/packages.py",
        )
    ]
    paths += [HERE / s for s in ("visible.json", "qualification.json", "PROTOCOL.md")]
    return {
        "name": "premises-v1",
        "prior": digest(previous),
        "connection": previous["connection"],
        "call_cap": CAP,
        "token_stop": STOP,
        "per_response": 6144,
        "workers": 1,
        "probes_per_round": 6,
        "max_repairs_per_path": 1,
        "files": {p.relative_to(HOME).as_posix(): text_hash(p) for p in sorted(paths)},
        "trials": [t.describe() for t in campaign.schedule()],
    }


def seal():
    check(not any(p.exists() for p in (RUN, SEAL, RECEIPTS)), "already opened")
    from . import downstream, fixtures

    check(
        digest(fixtures.collect()) == digest(parse_json(fixtures.VISIBLE.read_text("utf8"))),
        "changed examples",
    )
    check(
        digest(downstream.collect()) == digest(downstream.qualification()), "changed qualification"
    )
    meta = contract()
    runtime = binding()
    check(meta["connection"] == runtime["connection"] and safe(meta) and safe(runtime), "runtime")
    manifest = {**meta, "runtime": runtime}
    write_json(SEAL, manifest)
    print("sealed", len(meta["trials"]), digest(manifest))


def locked(online=False):
    m = parse_json(SEAL.read_text("utf8"))
    check(
        digest({k: v for k, v in m.items() if k != "runtime"}) == digest(contract()),
        "material drift",
    )
    if online:
        check(m["runtime"] == binding(), "changed desktop connection")
    return m


class Pause(Exception):
    pass


def collect(limit):
    check(1 <= limit <= CAP and not RECEIPTS.exists(), "closed or invalid allowance")
    m = locked(True)
    book = Book(RUN, m, limit)
    BLOCKS.mkdir(exist_ok=True)

    def request(key, stage, index, q):
        path = book.folder / f"{key}-{stage}-{index}.debit"
        if not path.exists() and (book.sent >= limit or book.count >= CAP or book.tokens >= STOP):
            raise Pause()
        return book.ask(key, stage, index, q)

    for t in campaign.schedule():
        p = BLOCKS / (t.key + ".json")
        if p.exists():
            audit(load(p), book.contract, t)
            continue
        try:
            row, _ = campaign.run(t, request, book.contract)
        except Pause:
            print("budget stop", t.key, book.count, book.tokens, flush=True)
            return
        audit(row, book.contract, t)
        save(p, row)
        errors = [c["reply"]["error"] for c in row["calls"] if "error" in c["reply"]]
        print(t.key, book.count, book.tokens, errors or "ok", flush=True)
        if any(
            e.startswith("http-")
            or e in ("bridge", "unresolved", "transport", "input", "stale", "redacted")
            for e in errors
        ):
            raise ValueError("retained service error")
    print("complete", book.count, book.tokens, flush=True)


def validate(rows):
    expected = digest(locked())
    paid = {}
    total = 0
    for t, r in zip(campaign.schedule(), rows, strict=True):
        audit(r, expected, t)
        check(
            set(r["uses"].values()) == set(range(len(r["calls"]))) and len(r["calls"]) <= 6,
            "unused call",
        )
        for i, c in enumerate(r["calls"]):
            key = t.key + "-" + str(i) + "-0"
            d = c["debit"]
            check(
                d["run"] == t.key
                and d["contract"] == expected
                and d["stage"] == i
                and d["turn"] == 0
                and key not in paid
                and c["purpose"] in ("port", "probe", "repair", "follow"),
                "altered request",
            )
            check(len(paid) < CAP and total < STOP, "budget exceeded")
            paid[key] = {k: c[k] for k in ("us", "debit", "reply")}
            total += c["reply"].get("total_tokens", 0)
    return paid


def physical(rows):
    paid = validate(rows)
    calls = RUN / "calls"
    check(
        set(paid)
        == {p.stem for p in calls.glob("*.reply")}
        == {p.stem for p in calls.glob("*.debit")}
        and len(list(BLOCKS.glob("*.json"))) == len(rows),
        "unmatched cost",
    )
    for key, attempt in paid.items():
        check(
            attempt == load(calls / (key + ".reply"))
            and attempt["debit"] == load(calls / (key + ".debit")),
            "changed payment",
        )
    print("reconciled", len(paid), sum(v["reply"].get("total_tokens", 0) for v in paid.values()))


def archive():
    rows = [load(BLOCKS / (t.key + ".json")) for t in campaign.schedule()]
    physical(rows)
    with RECEIPTS.open("x", encoding="utf8", newline="\n") as out:
        for r in rows:
            out.write(encode({"digest": digest(r), "data": r}) + "\n")
    print("archived", len(rows), text_hash(RECEIPTS))


def records():
    data = RECEIPTS.read_text("utf8")
    check(data.endswith("\n"), "incomplete archive")
    rows = []
    for s in data[:-1].split("\n"):
        item = parse_json(s)
        check(item["digest"] == digest(item["data"]), "altered block")
        rows.append(item["data"])
    validate(rows)
    return rows
