"""An append-once allowance bounded separately from the sealed main experiment."""

from __future__ import annotations
from comparison.broker import load, save
from comparison.wire import encode
from checks.engineering.ledger import check, text_hash, write_json
from checks.green_review.index import INDEX, verify as verify_main
from checks.responsibility import ledger as prior
from decision_agent.model import parse_json
from discovery.record import digest
from engineering.bridge import Book, safe
from . import source, calibration, campaign

HERE = source.HERE
HOME = prior.HOME
RUN = HOME / "runs" / "lineage-v1"
BLOCKS = RUN / "blocks"
SEAL = HERE / "seal.json"
RECEIPTS = HERE / "receipts.jsonl"
# 16 historical starts x at most 6 calls and 8 fresh starts x at most 7.
CAP = 152
STOP = 470_000
FIRST = {"requests": 267, "tokens": 1_350_843}
BOUND = (
    "__init__.py",
    "__main__.py",
    "source.py",
    "snapshots.json",
    "tickets.py",
    "runtime.py",
    "check.js",
    "campaign.py",
    "ledger.py",
    "calibration.py",
    "calibration-v8.json",
    "grading.py",
    "PROTOCOL.md",
)


def protocol():
    previous = prior.locked()
    paths = [HERE / name for name in BOUND]
    paths.extend(
        [
            HOME / "tests/test_lineage.py",
            prior.SEAL,
            prior.RECEIPTS,
            INDEX,
            HOME / "checks/green_review/source.py",
            HOME / "checks/green_review/packages.py",
            HOME / "checks/green_review/originals.json",
            HOME / "checks/green_review/node_shims.js",
            HOME / "checks/green_review/engines.py",
            HOME / "checks/green_review/independent.py",
        ]
    )
    return {
        "name": "lineage-v1",
        "prior": digest(previous),
        "connection": previous["connection"],
        "files": {p.relative_to(HOME).as_posix(): text_hash(p) for p in paths},
        "schedule": [t.describe() for t in campaign.schedule()],
        "call_cap": CAP,
        "token_stop": STOP,
        "earlier": FIRST,
        "per_response": 6144,
        "workers": 1,
    }


def preflight():
    verify_main()
    previous = prior.records()
    calls = [a for r in previous for a in r["calls"]]
    check(
        FIRST
        == {
            "requests": len(calls) + 3,
            "tokens": sum(i["reply"]["total_tokens"] for i in calls) + 5325,
        },
        "wrong prior usage",
    )
    check(
        FIRST["requests"] + CAP <= prior.CAP and FIRST["tokens"] + STOP + 110000 < prior.STOP,
        "combined budget",
    )
    expected = parse_json(calibration.SECOND.read_text("utf8"))
    check(expected["tasks"] == calibration.validate(), "initial tests drifted")


def seal():
    check(not SEAL.exists() and not RECEIPTS.exists() and not RUN.exists(), "already started")
    preflight()
    binding = prior.binding()
    info = protocol()
    check(binding["connection"] == info["connection"], "deployment changed")
    manifest = {**info, "runtime": binding}
    check(safe(manifest), "unsafe metadata")
    write_json(SEAL, manifest)
    print("sealed", digest(manifest))


def locked(online=False):
    m = parse_json(SEAL.read_text("utf8"))
    check(
        digest({k: v for k, v in m.items() if k != "runtime"}) == digest(protocol()),
        "conditions changed",
    )
    if online:
        check(m["runtime"] == prior.binding(), "runtime changed")
    return m


def collect(limit):
    check(1 <= limit <= CAP and not RECEIPTS.exists(), "closed or missing allowance")
    m = locked(True)
    preflight()
    book = Book(RUN, m, limit)
    BLOCKS.mkdir(exist_ok=True)

    def ask(run, stage, n, q):
        check(len(encode(q).encode("utf8")) < 96000, "request size")
        return book.ask(run, stage, n, q)

    for t in campaign.schedule():
        p = BLOCKS / (t.key + ".json")
        if p.exists():
            prior.audit(load(p), book.contract, t)
            continue
        if book.sent >= limit or book.count >= CAP or book.tokens >= STOP:
            print("allowance reached", book.count, book.tokens)
            return
        print(t.key, end=" ", flush=True)
        row, _ = campaign.play(t, ask, book.contract)
        prior.audit(row, book.contract, t)
        save(p, row)
        errors = [a["reply"]["error"] for a in row["calls"] if "error" in a["reply"]]
        print(
            "calls",
            len(row["calls"]),
            errors or "complete",
            "total",
            book.count,
            book.tokens,
            flush=True,
        )
        if any(
            e.startswith("http-")
            or e in ("transport", "stale", "input", "bridge", "unresolved", "redacted")
            for e in errors
        ):
            raise ValueError("service issue retained")


def validate(rows):
    expected = digest(locked())
    seen = set()
    count = tokens = 0
    for t, row in zip(campaign.schedule(), rows, strict=True):
        prior.audit(row, expected, t)
        for a in row["calls"]:
            d = a["debit"]
            unique = d["run"], d["stage"], d["turn"]
            check(
                d["run"] == t.key and d["contract"] == expected and unique not in seen,
                "duplicate request",
            )
            seen.add(unique)
            check(tokens < STOP and count < CAP, "above allowed usage")
            count += 1
            tokens += a["reply"].get("total_tokens", 0)
    check(
        count + FIRST["requests"] <= prior.CAP and tokens + FIRST["tokens"] <= prior.STOP,
        "cumulative limit",
    )


def archive():
    plan = campaign.schedule()
    rows = [load(BLOCKS / (t.key + ".json")) for t in plan]
    validate(rows)
    calls = RUN / "calls"
    billed = {p.stem: load(p) for p in calls.glob("*.reply")}
    check(set(billed) == {p.stem for p in calls.glob("*.debit")}, "unresolved physical attempt")
    for row in rows:
        for a in row["calls"]:
            d = a["debit"]
            stem = "-".join([row["trial"]["key"], str(d["stage"]), str(d["turn"])])
            check(
                billed.pop(stem) == {k: a[k] for k in ("us", "debit", "reply")}
                and d == load(calls / (stem + ".debit")),
                "different physical attempt",
            )
    check(not billed and len(list(BLOCKS.glob("*.json"))) == len(rows), "unmatched payments")
    with RECEIPTS.open("x", encoding="utf8", newline="\n") as fp:
        for row in rows:
            fp.write(encode({"digest": digest(row), "data": row}) + "\n")
    print("recorded", len(rows), text_hash(RECEIPTS))


def records():
    rows = []
    blob = RECEIPTS.read_text("utf8")
    check(blob.endswith("\n"), "unterminated archive")
    for line in blob[:-1].split("\n"):
        r = parse_json(line)
        check(r["digest"] == digest(r["data"]), "changed receipt")
        rows.append(r["data"])
    validate(rows)
    return rows
