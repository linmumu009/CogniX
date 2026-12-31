"""Precommitted route, inputs and decisions. No resampling on failure or resume."""
from __future__ import annotations
from comparison.broker import load, save
from discovery.record import digest, encode
from decision_agent.model import parse_json
from engineering.bridge import Book, safe
from checks.engineering.ledger import check, text_hash, write_json
from checks.responsibility import ledger as earlier
from . import calibrate, campaign, source

HERE = source.HERE
HOME = source.HOME
RUN = HOME / "runs" / "duty-v1"
BLOCKS = RUN / "blocks"
SEAL = HERE / "seal.json"
RECEIPTS = HERE / "receipts.jsonl"
CAP = 208
STOP = 800_000

BOUND = (
    "__init__.py",
    "__main__.py",
    "PROTOCOL.md",
    "source.py",
    "history.json",
    "callers.py",
    "tickets.py",
    "lab.py",
    "assert.js",
    "downstream.py",
    "calibrate.py",
    "calibration.json",
    "campaign.py",
    "ledger.py",
    "grading.py",
    "summary.py",
)


def conditions():
    v = earlier.locked()
    paths = [HERE / s for s in BOUND]
    paths.extend(sorted((HOME / "adjudication").glob("*.py")))
    paths.extend(
        HOME / s
        for s in (
            "tests/test_adjudication.py",
            "tests/test_duty.py",
            "checks/responsibility/seal.json",
            "checks/engineering_v8.js",
            "checks/engineering_v8.py",
            "checks/green_review/packages.py",
            "checks/green_review/engines.py",
            "checks/green_review/source.py",
            "checks/green_review/node_shims.js",
            "checks/green_review/originals.json",
            "checks/green_review/compatibility.py",
            "checks/lineage/source.py",
        )
    )
    return {
        "name": "duty-v1",
        "prior": digest(v),
        "connection": v["connection"],
        "files": {p.relative_to(HOME).as_posix(): text_hash(p) for p in paths},
        "schedule": [t.describe() for t in campaign.schedule()],
        "arms": list(campaign.ARMS),
        "call_cap": CAP,
        "token_stop": STOP,
        "workers": 1,
        "per_response": 6144,
        "max_repairs_per_arm": 1,
    }


def preflight():
    expected = parse_json(calibrate.FILE.read_text("utf8"))
    check(
        not expected["disagreements"] and expected["tasks"] == calibrate.validate(),
        "new calibration",
    )


def seal():
    check(not any(p.exists() for p in (SEAL, RECEIPTS, RUN)), "study already opened")
    preflight()
    info = conditions()
    runtime = earlier.binding()
    check(runtime["connection"] == info["connection"], "saved deployment changed")
    manifest = {**info, "runtime": runtime}
    check(safe(manifest), "unexpected metadata")
    write_json(SEAL, manifest)
    print("sealed", len(manifest["schedule"]), digest(manifest))


def locked(online=False):
    m = parse_json(SEAL.read_text("utf8"))
    check(
        digest({k: v for k, v in m.items() if k != "runtime"}) == digest(conditions()),
        "material drift",
    )
    if online:
        check(m["runtime"] == earlier.binding(), "runtime changed")
    return m


class Limit(Exception):
    pass


def collect(limit):
    check(1 <= limit <= CAP and not RECEIPTS.exists(), "missing allowance or already closed")
    m = locked(True)
    preflight()
    book = Book(RUN, m, limit)
    BLOCKS.mkdir(exist_ok=True)

    def request(key, stage, index, q):
        if not (book.folder / f"{key}-{stage}-{index}.debit").exists() and (
            book.sent >= limit or book.tokens >= STOP or book.count >= CAP
        ):
            raise Limit
        return book.ask(key, stage, index, q)

    for t in campaign.schedule():
        p = BLOCKS / (t.key + ".json")
        if p.exists():
            earlier.audit(load(p), book.contract, t)
            continue
        try:
            row, _ = campaign.run(t, request, book.contract)
        except Limit:
            print("budget stop", t.key, book.count, book.tokens, flush=True)
            return
        earlier.audit(row, book.contract, t)
        save(p, row)
        errors = [c["reply"]["error"] for c in row["calls"] if "error" in c["reply"]]
        print(t.key, "cumulative", book.count, book.tokens, errors or "ok", flush=True)
        if any(
            e.startswith("http-")
            or e in ("transport", "bridge", "unresolved", "input", "stale", "redacted")
            for e in errors
        ):
            raise ValueError("retained service error")
    print("complete", book.count, book.tokens, flush=True)


def validate(rows):
    contract = digest(locked())
    seen = set()
    tokens = 0
    for trial, row in zip(campaign.schedule(), rows, strict=True):
        earlier.audit(row, contract, trial)
        purposes = set()
        for a in row["calls"]:
            d = a["debit"]
            key = d["run"], d["stage"], d["turn"]
            check(
                d["contract"] == contract
                and key[0] == trial.key
                and key not in seen
                and a["purpose"] not in purposes
                and key[2] == 0
                and 0 <= key[1] <= 4,
                "unrecognized payment",
            )
            check(len(seen) < CAP and tokens < STOP, "budget exceeded")
            purposes.add(a["purpose"])
            seen.add(key)
            tokens += a["reply"].get("total_tokens", 0)


def archive():
    rows = [load(BLOCKS / (t.key + ".json")) for t in campaign.schedule()]
    validate(rows)
    calls = RUN / "calls"
    paid = {p.stem: load(p) for p in calls.glob("*.reply")}
    check(set(paid) == {p.stem for p in calls.glob("*.debit")}, "unresolved call")
    for row in rows:
        for a in row["calls"]:
            d = a["debit"]
            stem = f"{d['run']}-{d['stage']}-{d['turn']}"
            check(
                paid.pop(stem) == {k: a[k] for k in ("debit", "reply", "us")}
                and d == load(calls / (stem + ".debit")),
                "different physical attempt",
            )
    check(not paid and len(list(BLOCKS.glob("*.json"))) == len(rows), "unmatched records")
    with RECEIPTS.open("x", encoding="utf8", newline="\n") as fp:
        for r in rows:
            fp.write(encode({"digest": digest(r), "data": r}) + "\n")
    print("archived", len(rows), text_hash(RECEIPTS))


def records():
    rows = []
    content = RECEIPTS.read_text("utf8")
    check(content.endswith("\n"), "partial archive")
    for line in content[:-1].split("\n"):
        r = parse_json(line)
        check(r["digest"] == digest(r["data"]), "different receipt")
        rows.append(r["data"])
    validate(rows)
    return rows
