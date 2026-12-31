"""Additional matched repairs. No resampling of any primary model answer."""

from __future__ import annotations

from pathlib import Path

from checks.engineering.ledger import check, write_json, text_hash
from checks.premises import ledger as primary
from checks.premises.tasks import HOME
from checks.responsibility.ledger import check_call
from comparison.broker import load, save
from decision_agent.model import parse_json
from discovery.record import digest, encode
from engineering.bridge import Book, safe
from . import campaign

HERE = Path(__file__).resolve().parent
RUN = HOME / "runs" / "premise-paths-v1"
BLOCKS = RUN / "blocks"
SEAL = HERE / "seal.json"
RECEIPTS = HERE / "receipts.jsonl"
CAP = 56
STOP = 180_000


def conditions():
    prior = primary.locked()
    paths = sorted(HERE.glob("*.py")) + [
        HERE / "PROTOCOL.md",
        HOME / "checks/premise_review/evidence.py",
        HOME / "tests/test_premise_paths.py",
    ]
    return {
        "name": "premise-paths-v1",
        "connection": prior["connection"],
        "prior": digest(prior),
        "files": {p.relative_to(HOME).as_posix(): text_hash(p) for p in paths},
        "call_cap": CAP,
        "token_stop": STOP,
        "joint_calls": primary.CAP,
        "joint_stop": primary.STOP,
        "workers": 1,
        "max_repairs_per_arm": 1,
        "per_response": 6144,
        "cohorts": "all primary blocks",
    }


def seal():
    check(not any(p.exists() for p in (RUN, SEAL, RECEIPTS)), "study already open")
    info = conditions()
    check(safe(info), "bad manifest")
    write_json(SEAL, info)
    print("sealed", digest(info))


def locked():
    m = parse_json(SEAL.read_text("utf8"))
    check(digest(m) == digest(conditions()), "different follow-up")
    return m


def bound(articles):
    m = locked()
    return {
        **m,
        "initial_units": sum(len(r["calls"]) for r in articles),
        "initial_tokens": sum(
            x["reply"].get("total_tokens", 0) for r in articles for x in r["calls"]
        ),
        "initial_archive": text_hash(primary.RECEIPTS),
    }


def check_block(a, r, signature):
    check(
        r["contract"] == signature
        and r["trial"] == a["trial"]
        and r["prior"] == digest(a)
        and len(r["calls"]) <= 2
        and safe(r),
        "altered matched block",
    )
    for c in r["calls"]:
        check_call(c)


def collect(limit):
    check(1 <= limit <= CAP and not RECEIPTS.exists(), "invalid allowance or closed")
    primary.locked(True)
    articles = primary.records()
    m = bound(articles)
    book = Book(RUN, m, limit)
    BLOCKS.mkdir(exist_ok=True)

    def send(key, stage, index, q):
        debit = book.folder / f"{key}-{stage}-{index}.debit"
        if not debit.exists() and (
            book.sent >= limit
            or book.count >= CAP
            or book.tokens >= STOP
            or m["initial_units"] + book.count >= primary.CAP
            or m["initial_tokens"] + book.tokens >= primary.STOP
        ):
            raise primary.Pause()
        return book.ask(key, stage, index, q)

    for a in articles:
        key = a["trial"]["key"]
        p = BLOCKS / (key + ".json")
        if p.exists():
            check_block(a, load(p), book.contract)
            continue
        try:
            r, _ = campaign.run(a, send, book.contract)
        except primary.Pause:
            print("budget stop", key, book.count, book.tokens, flush=True)
            return
        check_block(a, r, book.contract)
        save(p, r)
        errors = [c["reply"]["error"] for c in r["calls"] if "error" in c["reply"]]
        print(key, book.count, book.tokens, errors or "ok", flush=True)
        if any(
            e.startswith("http-")
            or e in ("bridge", "unresolved", "transport", "input", "stale", "redacted")
            for e in errors
        ):
            raise ValueError("service error retained")
    print("complete", book.count, book.tokens, flush=True)


def validate(articles, rows):
    m = bound(articles)
    signature = digest(m)
    paid = {}
    total = 0
    for a, r in zip(articles, rows, strict=True):
        check_block(a, r, signature)
        check(
            set(j for origin, j in r["uses"].values() if origin == "extra")
            == set(range(len(r["calls"]))),
            "unused response",
        )
        prior = {c["debit"]["request"] for c in a["calls"]}
        for i, c in enumerate(r["calls"]):
            key = "b" + r["trial"]["key"]
            stem = key + "-" + str(i) + "-0"
            d = c["debit"]
            check(
                len(paid) < CAP
                and total < STOP
                and len(paid) + m["initial_units"] < primary.CAP
                and total + m["initial_tokens"] < primary.STOP,
                "allowance exceeded",
            )
            check(
                c["purpose"] == "repair"
                and d["contract"] == signature
                and stem not in paid
                and d["request"] not in prior
                and d["run"] == key
                and d["stage"] == i
                and d["turn"] == 0,
                "duplicate request",
            )
            total += c["reply"].get("total_tokens", 0)
            paid[stem] = {k: c[k] for k in ("reply", "debit", "us")}
            prior.add(d["request"])
    return paid


def physical(articles, rows):
    paid = validate(articles, rows)
    p = RUN / "calls"
    check(
        set(paid) == {f.stem for f in p.glob("*.reply")} == {f.stem for f in p.glob("*.debit")}
        and len(list(BLOCKS.glob("*.json"))) == len(articles),
        "orphan debit",
    )
    for stem, c in paid.items():
        check(
            load(p / (stem + ".reply")) == c and load(p / (stem + ".debit")) == c["debit"],
            "modified bill",
        )
    print(
        "matched requests", len(paid), sum(c["reply"].get("total_tokens", 0) for c in paid.values())
    )


def archive():
    articles = primary.records()
    rows = [load(BLOCKS / (a["trial"]["key"] + ".json")) for a in articles]
    physical(articles, rows)
    with RECEIPTS.open("x", encoding="utf8", newline="\n") as f:
        for r in rows:
            f.write(encode({"digest": digest(r), "data": r}) + "\n")
    print("archived", len(rows), text_hash(RECEIPTS))


def records():
    articles = primary.records()
    text = RECEIPTS.read_text("utf8")
    check(text.endswith("\n"), "incomplete additional archive")
    rows = []
    for line in text[:-1].split("\n"):
        item = parse_json(line)
        check(item["digest"] == digest(item["data"]), "changed follow-up receipt")
        rows.append(item["data"])
    validate(articles, rows)
    return articles, rows
