"""Preregister, debit before dispatch, freeze outputs and re-execute locally."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, ExitStack
from threading import Event, Lock
import os

from discovery.record import load, save, digest
from engineering.bridge import safe
from fieldtrial.campaign import text_hash, now
from fieldtrial.engine import Stop
from .design import (
    HERE,
    BATCH,
    LIVE,
    MODELS,
    T,
    CAP,
    WORKERS,
    N_CAL,
    settings,
    schedule,
    bank,
    prior,
    ceiling,
    check,
)
from .loop import Trial, replay, masked

SEAL = BATCH / "seal.json"
GATE = BATCH / "calibration.json"
RECORDS = BATCH / "records.json"
MASKED = LIVE / "anonymous.json"
PINNED = """
__init__.py __main__.py design.py loop.py observations.py campaign.py PROTOCOL.md score.py
../actiontrial/port.py ../actiontrial/desktop.cjs ../actiontrial/wire.py
../actiontrial/run.py ../actiontrial/design.py ../actiontrial/evidence.py
../actiontrial/batch/seal.json ../actiontrial/batch/records.json ../actiontrial/audit/__init__.py
../fieldtrial/contract.py ../fieldtrial/workspace.py ../fieldtrial/engine.py
../fieldtrial/judge/__init__.py ../fieldtrial/public_args/__init__.py
../fieldtrial/anchor/public.json ../fieldtrial/campaign.py ../fieldtrial/judge/preflight.py
../fieldtrial/anchor/private.json ../actiontrial/batch/scores.json preflight.py validation.py
../crossover/ledger.py ../crossover/protocol.py ../minimal/core.py ../minimal/store.py
../engineering/guest.cjs ../engineering/runner.py ../engineering/bridge.py
../engineering/package-lock.json ../responsibility/observe.cjs ../responsibility/lab.py
../integrated_agent/runtime.py ../cognix/connection.cjs ../decision_agent/cognix.py
../discovery/record.py ../decision_agent/model.py ../../desktop/providers.cjs
""".split()


def signature():
    paths = set(PINNED)
    for folder in ("text", "values", "audit", "../actiontrial/inquiry"):
        for p in (HERE / folder).rglob("*"):
            if (
                p.is_file()
                and p.suffix in (".py", ".json", ".txt", ".js", ".cjs")
                and not p.name.startswith("test_")
            ):
                paths.add(p.relative_to(HERE).as_posix())
    return dict(
        name="feedbacktrial-01",
        cap=CAP,
        output_cap=T,
        models=list(MODELS),
        workers_per_model=WORKERS,
        groups=schedule(),
        hashes={k: text_hash(HERE / k) for k in sorted(paths)},
    )


def seal():
    check(
        not any(path.exists() for path in (SEAL, GATE, RECORDS, LIVE / "calls")), "not a new trial"
    )
    check(len(bank()) == 21, "scope")
    for folder in ("text", "values"):
        for file in ("private.json", "validator.py", "schema.json", "sources.json"):
            check((HERE / folder / file).is_file(), "incomplete tasks")
    check(
        (HERE / "audit/__init__.py").is_file() and (HERE / "audit/extra.json").is_file(),
        "incomplete judge",
    )
    BATCH.mkdir(exist_ok=True)
    save(SEAL, dict(registered=now(), **signature()))
    print("sealed", len(load(SEAL)["hashes"]), digest(load(SEAL)))


def locked():
    seal = load(SEAL)
    check(seal == dict(registered=seal["registered"], **signature()), "changed registration")
    return seal


def retain(path, value):
    if not path.exists():
        save(path, value)
    check(value == load(path), "drift " + path.name)


@contextmanager
def exclusive():
    LIVE.mkdir(exist_ok=True, parents=True)
    with (LIVE / "owner.lock").open("a+b") as f:
        f.seek(0)
        if os.name == "nt":
            import msvcrt

            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def accounts(groups, records):
    bills = {}
    for g, r in zip(groups, records, strict=True):
        check(r["id"] == g["id"] and len(r["calls"]) <= ceiling(g), "wrong block")
        if not r.get("excluded"):
            review = {v["call"] for v in r["rows"] if v["call"] is not None}
            first = r["base"]["used"] if g["panel"] != "h" else 0
            check(
                set(range(first, len(r["calls"]))) == review and first <= len(r["calls"]),
                "unbound request",
            )
            check(len(r["rows"]) == len(g["ids"]), "missing endpoint")
        else:
            check(not r["calls"], "charge on excluded group")
        for c in r["calls"]:
            key = (c["uid"], c["turn"])
            check(key not in bills and c["turn"] == 0, "duplicate attempt")
            bills[key] = g["model"], c
    check(len(bills) <= CAP, "unfunded calls")
    return bills


def reconcile(book, groups, records):
    expected = accounts(groups, records)
    papers = list(book.folder.glob("*.debit"))
    check(
        len(papers) == len(list(book.folder.glob("*.reply"))) == book.count == len(expected),
        "unmatched debit",
    )
    for p in papers:
        d = load(p)
        result = load(p.with_suffix(".reply"))
        model, c = expected.pop((d["id"], d["turn"]))
        check(
            d["binding"] == book.binding
            and d["model"] == model
            and d == result["debit"]
            and d["request"] == c["request"]
            and c["reply"] == result["reply"]
            and c["us"] == result["us"],
            "private ledger mismatch",
        )
    check(not expected, "missing payment")


def execute(book, groups, cases, dest, *, first_only=False, gate_path=None, workers=WORKERS):
    paused = Event()
    lock = Lock()
    strikes = dict.fromkeys(MODELS, 0)
    historical = prior()
    records = []
    gate = {}

    def job(g):
        m = g["model"]
        path = dest / (g["id"] + ".json")

        def ask(ident, turn, q):
            if paused.is_set():
                raise Stop("collection paused")
            receipt = book.ask(dict(id=ident, model=m), turn, q)
            error = receipt["reply"].get("error", "")
            with lock:
                bad = error in ("timeout", "transport", "unresolved", "bridge") or error.startswith(
                    "http-"
                )
                if (
                    g["panel"] == "k"
                    and q["effort"] != "default"
                    and error in ("http-400", "http-422")
                ):
                    bad = False
                strikes[m] = strikes[m] + 1 if bad else 0
                if strikes[m] >= 2 or error in ("http-401", "http-403", "unresolved", "bridge"):
                    paused.set()
                if gate_path and (book.count % 10 == 0 or book.count <= N_CAL or bad):
                    print("registered", book.count, "measured tokens", book.tokens, flush=True)
            return receipt

        try:
            if path.exists():
                return replay(g, cases[g["task"]], gate, load(path), historical)
            r = Trial(g, cases[g["task"]], gate, ask, historical).run()
            save(path, r)
            return r
        except BaseException:
            paused.set()
            raise

    with ExitStack() as stack:
        pools = {m: stack.enter_context(ThreadPoolExecutor(workers)) for m in MODELS}

        def block(subset):
            jobs = [pools[g["model"]].submit(job, g) for g in subset]
            records.extend(f.result() for f in jobs)
            if paused.is_set():
                raise Stop("paused, reconcile before continuing")

        block(groups[:2])
        block(groups[2:N_CAL])
        gate.update(settings(groups[:N_CAL], records))
        if gate_path:
            retain(gate_path, gate)
        if first_only:
            reconcile(book, groups[:N_CAL], records)
            print(
                "calibration",
                [(m, v["alternate"], v["none"], v["low"]) for m, v in gate["decision"].items()],
            )
        else:
            for name, subset in [
                ("round 1", groups[18:66]),
                ("round 2", groups[66:114]),
                ("history", groups[114:]),
            ]:
                block(subset)
                if gate_path:
                    print(name, "complete", book.count, flush=True)
            reconcile(book, groups, records)
    return records


def collect(*, first_only):
    from crossover.ledger import Ledger, connections
    from actiontrial.port import send

    with exclusive():
        check(not RECORDS.exists(), "batch closed")
        check(first_only != GATE.exists(), "wrong stage")
        seal = locked()
        if not first_only:
            check(
                all(t["alternate"] and t["none"] for t in load(GATE)["decision"].values()),
                "preregistered deployments unavailable, stop for review",
            )
        book = Ledger(LIVE, digest(seal), connections(MODELS), CAP, transport=send)
        target = LIVE / "groups"
        target.mkdir(exist_ok=True)
        clock = LIVE / "started.json"
        if not clock.exists():
            save(clock, dict(at=now(), seal=digest(seal)))
        check(load(clock)["seal"] == digest(seal), "different trial")
        records = execute(
            book, seal["groups"], bank(), target, first_only=first_only, gate_path=GATE
        )
        check(locked() == seal, "changed inputs")
        if not first_only:
            result = dict(
                seal=digest(seal),
                started=load(clock)["at"],
                ended=now(),
                records=records,
                charged=book.count,
            )
            check(safe(result), "unsafe archive")
            save(RECORDS, result)
            print("closed", book.count, digest(result))


def verify(export=False):
    seal = locked()
    groups = seal["groups"]
    raw = load(RECORDS)
    records = raw["records"]
    check(
        raw["seal"] == digest(seal)
        and safe(raw)
        and len(accounts(groups, records)) == raw["charged"],
        "ledger mismatch",
    )
    gate = settings(groups[:N_CAL], records[:N_CAL])
    check(gate == load(GATE), "calibration changed")
    historical = prior()
    cases = bank()

    def one(pair):
        g, r = pair
        return replay(g, cases[g["task"]], gate, r, historical)

    with ThreadPoolExecutor(4) as pool:
        rebuilt = list(pool.map(one, zip(groups, records, strict=True)))
    blind = masked(groups, rebuilt)
    if export:
        LIVE.mkdir(exist_ok=True, parents=True)
        retain(MASKED, blind)
    print(
        "offline replay",
        raw["charged"],
        "registrations",
        len(blind),
        "endpoints",
        digest(blind),
        flush=True,
    )
    return blind
