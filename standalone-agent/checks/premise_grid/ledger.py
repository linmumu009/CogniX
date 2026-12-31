"""Third set of fresh ports with a separate seal and shared global spending limits."""

from checks.engineering.ledger import check, write_json, text_hash
from checks.premises import ledger as primary
from checks.premise_paths import ledger as supplement
from checks.premises.tasks import HOME
from checks.responsibility.ledger import audit
from comparison.broker import load, save
from discovery.record import digest, encode
from decision_agent.model import parse_json
from engineering.bridge import Book, safe
from . import campaign
from .catalog import HERE, VISIBLE, REFERENCE

RUN = HOME / "runs" / "premise-grid-v1"
BLOCKS = RUN / "blocks"
SEAL = HERE / "seal.json"
RECEIPTS = HERE / "receipts.jsonl"
CAP = 64
STOP = 280_000


def contract():
    parent = supplement.locked()
    paths = sorted(HERE.glob("*.py")) + [
        HERE / "PROTOCOL.md",
        VISIBLE,
        REFERENCE,
        HOME / "premise_finite.py",
        HOME / "tests/test_premise_grid.py",
        HOME / "checks/premise_review/tally.py",
        primary.RECEIPTS,
        supplement.RECEIPTS,
    ]
    a, b = supplement.records()
    previous = [c for r in a + b for c in r["calls"]]
    units = sum(c["reply"]["total_tokens"] for c in previous)
    check(len(previous) + CAP <= primary.CAP and units + STOP <= primary.STOP, "bad joint budget")
    return {
        "name": "premise-grid-v1",
        "prior": digest(parent),
        "connection": parent["connection"],
        "call_cap": CAP,
        "token_stop": STOP,
        "per_response": 6144,
        "workers": 1,
        "initial_calls": len(previous),
        "initial_units": units,
        "probes_per_round": 6,
        "max_repairs_per_path": 1,
        "files": {p.relative_to(HOME).as_posix(): text_hash(p) for p in sorted(paths)},
        "trials": [t.describe() for t in campaign.schedule()],
    }


def seal():
    check(not any(p.exists() for p in (RUN, SEAL, RECEIPTS)), "already opened")
    from .reference import run

    run()
    meta = contract()
    check(safe(meta), "unexpected metadata")
    write_json(SEAL, meta)
    print("sealed", len(meta["trials"]), digest(meta))


def locked(online=False):
    primary.locked(online)
    m = parse_json(SEAL.read_text("utf8"))
    check(digest(m) == digest(contract()), "material drift")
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
            row, _ = campaign.study(t, request, book.contract)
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
            set(r["uses"].values()) == set(range(len(r["calls"]))) and 1 <= len(r["calls"]) <= 4,
            "unused call",
        )
        check(
            len(set(c["debit"]["request"] for c in r["calls"])) == len(r["calls"]),
            "duplicate payment",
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
                and c["purpose"] in ("port", "probe", "repair"),
                "altered request",
            )
            check(len(paid) < CAP and total < STOP, "budget exceeded")
            paid[key] = {k: c[k] for k in ("us", "debit", "reply")}
            total += c["reply"].get("total_tokens", 0)
    check(total + locked()["initial_units"] <= primary.STOP, "combined allowance exceeded")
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
