"""A separate precommitment. No new payments in the first study or during replay."""
from __future__ import annotations
from checks.duty.ledger import locked as prior
from checks.engineering.ledger import check, text_hash, write_json
from checks.responsibility.ledger import audit, binding
from comparison.broker import load, save
from decision_agent.model import parse_json
from discovery.record import digest, encode
from engineering.bridge import Book, safe
from . import archive as origin, campaign, evaluation, finite

ROOT = origin.HOME
HERE = origin.HERE
SEAL = HERE / "seal.json"
RECEIPTS = HERE / "receipts.jsonl"
RUN = ROOT / "runs" / "authority-v1"
BLOCKS = RUN / "blocks"
CAP = 37
STOP = 130_000


def conditions():
    previous = prior()
    paths = [p for root in (HERE, ROOT / "scope_agent") for p in root.glob("*.py")]
    paths.extend(
        [
            origin.FILE,
            evaluation.CALIBRATION,
            HERE / "PROTOCOL.md",
            ROOT / "checks/duty/seal.json",
            ROOT / "tests/test_authority.py",
        ]
    )
    return {
        "name": "authority-v1",
        "connection": previous["connection"],
        "prior": digest(previous),
        "call_cap": CAP,
        "token_stop": STOP,
        "workers": 1,
        "per_response": 6144,
        "files": {p.relative_to(ROOT).as_posix(): text_hash(p) for p in sorted(paths)},
        "trials": [t.describe() for t in campaign.schedule()],
    }


def preflight():
    cal = parse_json(evaluation.CALIBRATION.read_text("utf8"))
    check(
        cal["theory"] == finite.totals() and not cal["disagreements"],
        "theory or engine disagreement",
    )
    check(cal["programs"] == evaluation.confirm(), "transfer case drift")


def seal():
    check(not any(p.exists() for p in (RUN, SEAL, RECEIPTS)), "already started")
    preflight()
    m = conditions()
    check(safe(m), "unsafe mandate")
    write_json(SEAL, m)
    print("sealed", digest(m))


def locked():
    m = parse_json(SEAL.read_text("utf8"))
    check(digest(m) == digest(conditions()), "changed protocol")
    return m


def collect(limit):
    from checks.duty.ledger import records as earlier

    check(0 < limit <= CAP and not RECEIPTS.exists(), "sealed or invalid allowance")
    prior_rows = earlier()
    check(len(prior_rows) == 48, "must finish the first study before incurring new costs")
    check(binding() == prior()["runtime"], "desktop deployment changed")
    preflight()
    m = locked()
    book = Book(RUN, m, limit)
    BLOCKS.mkdir(exist_ok=True)
    for t in campaign.schedule():
        path = BLOCKS / (t.key + ".json")
        if path.exists():
            audit(load(path), book.contract, t)
            continue
        if book.count >= CAP or book.sent >= limit or book.tokens >= STOP:
            print("unavailable", book.count, book.tokens, flush=True)
            return
        row, _ = campaign.run(t, book.ask, book.contract)
        audit(row, book.contract, t)
        save(path, row)
        errors = [a["reply"]["error"] for a in row["calls"] if "error" in a["reply"]]
        print(t.key, book.count, book.tokens, errors or "ok", flush=True)
        if any(
            e.startswith("http-")
            or e in ("transport", "unresolved", "input", "bridge", "stale", "redacted")
            for e in errors
        ):
            raise ValueError("service issue retained")


def validate(rows):
    key = digest(locked())
    tokens = 0
    paid = {}
    for t, r in zip(campaign.schedule(), rows, strict=True):
        audit(r, key, t)
        for a in r["calls"]:
            d = a["debit"]
            stem = f"{t.key}-{d['stage']}-{d['turn']}"
            check(
                d["contract"] == key
                and d["run"] == t.key
                and d["turn"] == 0
                and d["stage"] in (0, 1)
                and stem not in paid
                and len(paid) < CAP
                and tokens < STOP,
                "unrecognized payment",
            )
            tokens += a["reply"].get("total_tokens", 0)
            paid[stem] = {k: a[k] for k in ("debit", "reply", "us")}
    return paid


def archive():
    rows = [load(BLOCKS / (t.key + ".json")) for t in campaign.schedule()]
    paid = validate(rows)
    calls = RUN / "calls"
    check(
        {p.stem for p in calls.glob("*.reply")}
        == set(paid)
        == {p.stem for p in calls.glob("*.debit")}
        and len(list(BLOCKS.glob("*.json"))) == len(rows),
        "unmatched payments",
    )
    for key, attempt in paid.items():
        check(
            attempt == load(calls / (key + ".reply"))
            and attempt["debit"] == load(calls / (key + ".debit")),
            "physical log differs",
        )
    with RECEIPTS.open("x", encoding="utf8", newline="\n") as fp:
        for r in rows:
            fp.write(encode({"data": r, "digest": digest(r)}) + "\n")
    print("archived", len(rows), len(paid), text_hash(RECEIPTS))


def records():
    text = RECEIPTS.read_text("utf8")
    check(text.endswith("\n"), "incomplete records")
    rows = []
    for line in text[:-1].split("\n"):
        item = parse_json(line)
        check(item["digest"] == digest(item["data"]), "changed row")
        rows.append(item["data"])
    validate(rows)
    return rows
