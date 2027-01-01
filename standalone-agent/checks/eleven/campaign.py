"""Decide first. This module has no evaluator for reserved inputs."""
from __future__ import annotations

from pathlib import Path
from tempfile import TemporaryDirectory
from discovery.record import digest, load, save
from engineering.bridge import Book, connection, safe
from integrated_agent.runtime import Runtime, compiler
from deliberation.proposals import request
from deliberation.session import Session
from checks.engineering.ledger import text_hash, check
from .services import domains, NAMES

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
LIVE = ROOT / "runs" / "eleven"
SEAL = HERE / "seal.json"
ARCHIVE = HERE / "archive.json"
CAP = 60
BUDGET = 3
PRIMARY = ("decision", "coverage")
CONTROLS = ("direct", "greedy", "dispute")


def schedule():
    for j, d in enumerate(domains()):
        for mode in (0, 1):
            pair = PRIMARY if (mode + j) % 2 == 0 else PRIMARY[::-1]
            yield d, mode, dict(
                name=d.name,
                mode=mode,
                cut=("", "before", "after")[j % 3],
                arms=list(CONTROLS + pair),
            )


def protocol():
    paths = list((ROOT / "deliberation").glob("*.py"))
    paths += [
        HERE / f
        for f in (
            "PROTOCOL.md",
            "DESIGN.md",
            "services.py",
            "campaign.py",
            "score.py",
            "__main__.py",
            "__init__.py",
        )
    ]
    paths += [
        ROOT / f
        for f in (
            "checks/tenth/seal.json",
            "checks/green_review/engines.py",
            "checks/engineering_v8.py",
            "checks/engineering_v8.js",
            "tests/test_eleven.py",
        )
    ]
    return dict(
        version=1,
        cap=CAP,
        credits=BUDGET,
        route=["aliyun", "qwen4-max", "openai-responses"],
        max_output=6144,
        files={p.relative_to(ROOT).as_posix(): text_hash(p) for p in sorted(paths)},
        domains=[d.validate() for d in domains()],
        schedule=[spec for _, _, spec in schedule()],
    )


def seal():
    check(not LIVE.exists() and not ARCHIVE.exists(), "study already started")
    from checks.tenth.ledger import locked as check_base

    check_base()
    compiler()
    data = protocol()
    check(
        tuple(v["issue"] for v in data["domains"]) == NAMES and len(NAMES) * 5 == CAP,
        "invalid assignment",
    )
    check(
        all(
            safe(request(d.task(0))) and request(d.task(0)) == request(d.task(1)) for d in domains()
        ),
        "unpaired prompts",
    )
    save(SEAL, data)
    print("sealed", digest(data))


def locked():
    data = load(SEAL)
    check(digest(data) == digest(protocol()), "study drift")
    from checks.tenth.ledger import locked as check_base

    check_base()
    return digest(data)


def keep(path, data):
    if path.exists():
        check(digest(load(path)) == digest(data), "changed receipt " + path.name)
    else:
        save(path, data)


class Ledger:
    def __init__(self, contract, *, book=None, archived=None):
        self.contract = contract
        self.book = book
        self.archived = archived
        self.calls = {}
        self.slots = {}
        self.events = {}

    def log(self, slot):
        def write(kind, event):
            stream = self.events.setdefault(slot, [])
            obj = dict(kind=kind, digest=digest(event))
            if self.book:
                # Durable precommit before the first reference call. A restart
                # must see exactly the same event and may not overwrite it.
                keep(LIVE / f"{slot}-{len(stream)}.event", dict(obj, data=event))
            stream.append(obj)

        return write

    def ask(self, domain, mode, arm, q):
        check(safe(q), "unsafe proposal")
        first = arm == "initial"
        stem = domain.name if first else domain.name + "-" + str(mode)
        key = stem + "-" + arm
        check(arm in PRIMARY + ("initial",) and key not in self.slots, "invalid slot")
        # Deduplicate only identical questions for this exact configuration.
        same = [
            k
            for k, c in self.calls.items()
            if not first and k.startswith(stem + "-") and c["debit"]["request"] == digest(q)
        ]
        charged = same[0] if same else key
        if not same:
            check(len(self.calls) < CAP, "no remaining calls")
            stage = 0 if first else 1
            if self.book:
                rec = self.book.ask(key, stage, 0, q)
            else:
                rec = self.archived[charged]
            v = rec["debit"]
            check(
                safe(rec)
                and v
                == dict(
                    contract=digest(self.contract),
                    run=key,
                    stage=stage,
                    turn=0,
                    request=digest(q),
                    context=digest(q["system"]),
                    chars=len(q["system"]),
                    work=digest(q["input"]),
                ),
                "unmatched proposal",
            )
            usage = rec["reply"]
            check(sum(f in usage for f in ("plan", "error", "end")) == 1, "untyped reply")
            if "total_tokens" in usage:
                check(
                    usage["input_tokens"] + usage["output_tokens"] == usage["total_tokens"],
                    "usage mismatch",
                )
            self.calls[key] = rec
            if self.book and isinstance(self.book, Book):
                print(
                    len(self.calls),
                    key,
                    usage.get("error", usage.get("end", "received")),
                    usage.get("total_tokens", "unmetered"),
                    flush=True,
                )
        self.slots[key] = charged
        return self.calls[charged]["reply"]


def execute(ledger, *, until=len(NAMES), parallel=True):
    items = []
    runtime = Runtime()
    for d, mode, spec in schedule():
        if NAMES.index(d.name) >= until:
            break
        task = d.task(mode)
        if mode == 0:
            initial = ledger.ask(d, 0, "initial", request(task))
        runner = Session(task, initial, parallel=parallel, runtime=runtime)
        paths = {}
        for arm in spec["arms"]:
            slot = f"{d.name}-{mode}-{arm}"

            def repair(q):
                return ledger.ask(d, mode, arm, q)

            with TemporaryDirectory(prefix="choice-") as folder:
                paths[arm] = runner.run(
                    arm,
                    BUDGET,
                    d.lookup(mode),
                    Path(folder),
                    cut=spec["cut"],
                    repair=repair if arm in PRIMARY else None,
                    emit=ledger.log(slot),
                )
        row = dict(spec=spec, paths=paths, **runner.snapshot())
        if ledger.book:
            keep(LIVE / f"{d.name}-{mode}.json", row)
            print(d.name, mode, "recorded", flush=True)
        items.append(row)
    return dict(
        items=items,
        contract=ledger.contract,
        slots=ledger.slots,
        calls=ledger.calls,
        events=ledger.events,
    )


def collect(cap, until):
    check(
        cap == CAP and 1 <= until <= len(NAMES) and not ARCHIVE.exists(), "closed or invalid budget"
    )
    signature = locked()
    c = connection()
    contract = dict(connection=c, call_cap=CAP, token_stop=2_000_000, protocol=signature)
    check(safe(contract), "unsafe route")
    LIVE.mkdir(parents=True, exist_ok=True)
    keep(LIVE / "contract.json", contract)
    book = Book(LIVE, contract, CAP)
    ledger = Ledger(contract, book=book)
    result = execute(ledger, until=until)
    if until == len(NAMES):
        check(
            len(ledger.calls) == book.count <= CAP and safe(result), "extra debit or unsafe record"
        )
        # Keep only results after confirming that all forecast/action pairs were logged.
        check(
            len(list(LIVE.glob("*.event"))) == sum(map(len, ledger.events.values())),
            "unexpected event",
        )
        save(ARCHIVE, result)
        print("frozen", len(result["items"]), len(ledger.calls), digest(result))


def archive():
    data = load(ARCHIVE)
    c = data["contract"]
    check(c["protocol"] == locked() and c["call_cap"] == CAP and safe(data), "wrong study")
    check(len(data["items"]) == 2 * len(NAMES) and len(data["calls"]) <= CAP, "incomplete paths")
    return data


def replay(parallel=False):
    data = archive()
    l = Ledger(data["contract"], archived=data["calls"])
    rebuilt = execute(l, parallel=parallel)
    check(digest(rebuilt) == digest(data), "different decisions, forecasts, or files")
    print("matched", len(rebuilt["items"]), len(l.calls), digest(rebuilt))
