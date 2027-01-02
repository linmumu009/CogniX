"""Registered, metered blocks and a separate no-network replay."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, ExitStack
import os
from threading import Lock, Event

from discovery.record import load, save, digest
from engineering.bridge import safe
from fieldtrial.campaign import now, text_hash
from fieldtrial.engine import Stop
from .design import BATCH, CAP, HERE, LIVE, MODELS, PER_GROUP, WORKERS, T, bank, check, schedule
from .run import Group, anonymous, replay, settings

MANIFEST = BATCH / "seal.json"
RECORDS = BATCH / "records.json"
GATE = BATCH / "calibration.json"
MASKED = LIVE / "anonymous.json"
PINNED = """
__init__.py __main__.py PROTOCOL.md design.py wire.py run.py campaign.py desktop.cjs port.py score.py
../fieldtrial/contract.py ../fieldtrial/engine.py ../fieldtrial/campaign.py
../fieldtrial/workspace.py ../fieldtrial/public_args/__init__.py ../fieldtrial/judge/__init__.py
../fieldtrial/desktop.cjs ../fieldtrial/anchor/public.json ../fieldtrial/anchor/private.json
../fieldtrial/investigation/public.json ../fieldtrial/investigation/private.json
../fieldtrial/investigation/tools.json ../fieldtrial/investigation/authority.json
../fieldtrial/batch/inputs.json ../fieldtrial/batch/records.json
../crossover/ledger.py ../minimal/core.py ../minimal/store.py
../engineering/guest.cjs ../engineering/runner.py ../engineering/bridge.py
../engineering/package-lock.json ../responsibility/observe.cjs ../responsibility/lab.py
../integrated_agent/runtime.py ../cognix/connection.cjs ../decision_agent/cognix.py
../discovery/record.py ../decision_agent/model.py ../../desktop/providers.cjs
""".split()


def signature():
    keys = list(PINNED)
    for folder in ("work", "inquiry", "audit"):
        keys.extend(
            f.relative_to(HERE).as_posix()
            for f in (HERE / folder).rglob("*")
            if f.is_file()
            and f.suffix in (".json", ".js", ".cjs", ".py", ".txt")
            and not f.name.startswith("test_")
        )
    return dict(
        name="actiontrial-01",
        cap=CAP,
        output_cap=T,
        models=list(MODELS),
        workers_per_model=WORKERS,
        groups=schedule(),
        hashes={k: text_hash(HERE / k) for k in sorted(keys)},
    )


def seal():
    check(
        not any(p.exists() for p in (MANIFEST, RECORDS, GATE, LIVE / "calls")), "not a fresh trial"
    )
    bank()
    for p in (
        "audit/__init__.py",
        "work/private.json",
        "inquiry/private.json",
        "inquiry/validator.py",
        "inquiry/authority.json",
        "audit/challenges.json",
    ):
        check((HERE / p).is_file(), "incomplete registration")
    BATCH.mkdir(exist_ok=True)
    save(MANIFEST, dict(registered=now(), **signature()))
    print("registered", digest(load(MANIFEST)))


def locked():
    data = load(MANIFEST)
    change = load(BATCH / "amendment.json")
    failure = load(BATCH / "interruption.json")
    check(
        change["original"] == failure["seal"] == digest(data)
        and change["interruption"] == digest(failure),
        "interruption mismatch",
    )
    check(
        set(change["replacement"]) == {"run.py", "desktop.cjs", "campaign.py"}, "unknown amendment"
    )
    expected = dict(data, hashes={**data["hashes"], **change["replacement"]})
    check(expected == dict(registered=data["registered"], **signature()), "registration changed")
    return data


def retain(path, value):
    if not path.exists():
        save(path, value)
    check(load(path) == value, "different saved result " + path.name)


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
    calls = {}
    for g, r in zip(groups, records, strict=True):
        check(g["id"] == r["id"] and len(r["calls"]) <= PER_GROUP[g["task"][0]], "wrong block")
        check(
            {i for row in r["rows"] for i in row["calls"]} == set(range(len(r["calls"]))),
            "unused request",
        )
        for c in r["calls"]:
            key = (c["uid"], c["turn"])
            check(key not in calls and key[1] in (0, 1), "duplicate payment")
            calls[key] = (g["model"], c)
    check(len(calls) <= CAP, "cap")
    return calls


def reconcile(book, groups, records):
    tracked = accounts(groups, records)
    papers = list(book.folder.glob("*.debit"))
    check(
        len(papers) == len(list(book.folder.glob("*.reply"))) == book.count == len(tracked),
        "unresolved request",
    )
    for paper in papers:
        d = load(paper)
        r = load(paper.with_suffix(".reply"))
        m, c = tracked.pop((d["id"], d["turn"]))
        check(
            d == r["debit"]
            and d["model"] == m
            and d["binding"] == book.binding
            and d["request"] == c["request"]
            and r["reply"] == c["reply"]
            and r["us"] == c["us"],
            "payment or route mismatch",
        )
    check(not tracked, "unmatched receipt")


def calibrate(groups, records):
    gate = settings(groups[:16], records[:16])
    return dict(
        decision=gate,
        reference=digest(records[:16]),
        charged=len(accounts(groups[:16], records[:16])),
    )


def execution(book, groups, cases, dest, *, first_only=False, seal_id=None, checkpoints=True):
    """One worker owns the entire paired group. A stopped worker never retries a request."""
    guard = Lock()
    stop = Event()
    strikes = dict.fromkeys(MODELS, 0)
    gate = {}

    def execute(g):
        path = dest / (g["id"] + ".json")
        m = g["model"]
        case = cases[g["opening"] or g["task"]]
        if path.exists():
            try:
                return replay(g, case, gate, load(path))
            except BaseException:
                stop.set()
                raise

        def ask(uid, turn, q):
            if stop.is_set():
                raise Stop("campaign paused")
            receipt = book.ask(dict(id=uid, model=m), turn, q)
            why = receipt["reply"].get("error", "ok")
            with guard:
                unavailable = why in ("timeout", "transport") or why.startswith("http-")
                setting_rejected = (
                    g["rep"] == 0 and q["effort"] != "default" and why in ("http-400", "http-422")
                )
                strikes[m] = strikes[m] + 1 if unavailable and not setting_rejected else 0
                if strikes[m] >= 2 or why in ("http-401", "http-403"):
                    stop.set()
                if checkpoints:
                    print("registered", book.count, "known tokens", book.tokens, flush=True)
            return receipt

        try:
            result = Group(g, case, gate, ask).run()
            save(path, result)
            return result
        except BaseException:
            stop.set()
            raise

    records = []
    with ExitStack() as stack:
        pools = {m: stack.enter_context(ThreadPoolExecutor(WORKERS)) for m in MODELS}

        def block(block_groups):
            jobs = [pools[g["model"]].submit(execute, g) for g in block_groups]
            records.extend(f.result() for f in jobs)
            if stop.is_set():
                raise Stop("service unavailable, reconcile before continuing")

        block(groups[:2])
        block(groups[2:16])
        cal = calibrate(groups, records)
        gate.update(cal["decision"])
        if first_only:
            reconcile(book, groups[:16], records)
        if checkpoints:
            retain(GATE, dict(seal=seal_id, **cal))
            print("calibration locked", gate, flush=True)
        if not first_only:
            for rep in (1, 2):
                block([g for g in groups if g["rep"] == rep])
                if checkpoints:
                    print("round complete", rep, book.count, flush=True)
    if not first_only:
        reconcile(book, groups, records)
    return records


def collect(first_only=False):
    from .port import open_book

    with exclusive():
        check(not RECORDS.exists(), "already closed")
        if not first_only:
            check(GATE.exists(), "run the calibration separately first")
        else:
            check(not GATE.exists(), "calibration closed")
        s = locked()
        cases = bank()
        book = open_book(s)
        for item in load(BATCH / "interruption.json")["lost"]:
            before = load(book.folder / (item["uid"] + "-0.reply"))
            check(
                before["debit"]["request"] == item["request"]
                and before["reply"] == item["reply"]
                and before["us"] == item["us"],
                "startup failure not present in original ledger",
            )
        dest = LIVE / "groups"
        dest.mkdir(exist_ok=True)
        clock = LIVE / "started.json"
        if not clock.exists():
            save(clock, dict(at=now(), seal=digest(s)))
        check(load(clock)["seal"] == digest(s), "different run")
        records = execution(
            book, s["groups"], cases, dest, first_only=first_only, seal_id=digest(s)
        )
        check(locked() == s, "changed while collecting")
        if not first_only:
            archive = dict(
                seal=digest(s),
                records=records,
                charged=book.count,
                started=load(clock)["at"],
                ended=now(),
            )
            check(safe(archive), "sensitive material")
            save(RECORDS, archive)
            print("closed", book.count, digest(archive))


def verify(export=False):
    s = locked()
    groups = s["groups"]
    archive = load(RECORDS)
    records = archive["records"]
    calls = accounts(groups, records)
    check(
        archive["seal"] == digest(s) and archive["charged"] == len(calls) and safe(archive),
        "wrong account",
    )
    cal = calibrate(groups, records)
    check(load(GATE) == dict(seal=digest(s), **cal), "different calibration")
    cases = bank()

    def one(pair):
        g, r = pair
        return replay(g, cases[g["opening"] or g["task"]], cal["decision"], r)

    with ThreadPoolExecutor(4) as pool:
        rebuilt = list(pool.map(one, zip(groups, records, strict=True)))
    blind = anonymous(groups[16:], rebuilt[16:])
    if export:
        LIVE.mkdir(parents=True, exist_ok=True)
        retain(MASKED, blind)
    print(
        "offline replay", len(calls), "charges", len(blind), "main paths", digest(blind), flush=True
    )
    return blind
