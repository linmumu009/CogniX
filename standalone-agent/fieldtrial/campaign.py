"""Fixed schedule, budget reconciliation, per-group checkpoints and independent offline replay."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
from datetime import datetime, timezone
from hashlib import sha256
import os
from threading import Event, Lock
from time import perf_counter_ns
from discovery.record import digest, load, save
from engineering.bridge import safe
from .contract import BATCH, CAP, HERE, LIVE, MODELS, T, bank, check, read, schedule
from .engine import Stop, anonymous, paths, play, replay
from .port import open_book

PROTOCOL = "fieldtrial-01"
WORKERS = 3
MANIFEST = BATCH / "seal.json"
RECORDS = BATCH / "records.json"
BLIND = LIVE / "anonymous.json"
ANCHOR = LIVE / "anchors.json"
PINNED = (
    "PROTOCOL.md",
    "contract.py",
    "campaign.py",
    "engine.py",
    "workspace.py",
    "port.py",
    "desktop.cjs",
    "__main__.py",
    "__init__.py",
    "../crossover/ledger.py",
    "../minimal/core.py",
    "../minimal/store.py",
    "../engineering/guest.cjs",
    "../engineering/runner.py",
    "../engineering/bridge.py",
    "../engineering/package-lock.json",
    "../responsibility/observe.cjs",
    "../responsibility/lab.py",
    "../integrated_agent/runtime.py",
    "../cognix/connection.cjs",
    "../decision_agent/cognix.py",
    "../discovery/record.py",
    "../decision_agent/model.py",
    "../../desktop/providers.cjs",
)


def now():
    return datetime.now(timezone.utc).isoformat()


def text_hash(path):
    return sha256(path.read_text("utf8").encode("utf8")).hexdigest()


def hashes():
    keys = list(PINNED)
    for name in ("work", "investigation", "anchor", "judge"):
        keys.extend(
            f.relative_to(HERE).as_posix()
            for f in (HERE / name).rglob("*")
            if f.is_file() and f.suffix in (".json", ".py", ".js", ".cjs", ".txt")
        )
    return {k: text_hash(HERE / k) for k in sorted(keys)}


def signature():
    return dict(
        name=PROTOCOL,
        hashes=hashes(),
        groups=schedule(),
        workers_per_model=WORKERS,
        cap=CAP,
        output_cap=T,
        models=list(MODELS),
        effort="provider default",
    )


def seal():
    check(
        not MANIFEST.exists() and not RECORDS.exists() and not (LIVE / "calls").exists(),
        "not fresh",
    )
    bank()
    check(len(read(HERE / "investigation/tools.json")) == 6, "tools")
    data = signature()
    BATCH.mkdir(exist_ok=True)
    save(MANIFEST, dict(registered=now(), **data))
    print("registered", digest(load(MANIFEST)), len(data["hashes"]), "files")


def locked():
    s = load(MANIFEST)
    check(s == dict(registered=s["registered"], **signature()), "registration changed")
    return s


@contextmanager
def exclusive():
    """An advisory process lock is released by the OS even if a collector exits abruptly."""
    LIVE.mkdir(exist_ok=True, parents=True)
    with (LIVE / "owner.lock").open("a+b") as f:
        f.seek(0)
        if os.name == "nt":
            import msvcrt

            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(f, fcntl.LOCK_NB | fcntl.LOCK_EX)
        yield


def flatten(groups):
    result = {}
    for g in groups:
        for path in paths(g):
            for turn, c in enumerate(path["calls"]):
                key = (path["id"], turn)
                check(key not in result and turn < 2, "duplicated or extra debit")
                result[key] = c
    return result


def account(s, archive):
    check(archive["seal"] == digest(s) and safe(archive), "foreign batch")
    calls = flatten(archive["records"])
    check(len(calls) == archive["charged"] <= CAP, "budget mismatch")
    return calls


def reconcile(s, book, archive):
    calls = account(s, archive)
    papers = list(book.folder.glob("*.debit"))
    check(len(papers) == len(list(book.folder.glob("*.reply"))) == book.count, "unresolved attempt")
    expected = {r["id"]: g["model"] for g in s["groups"] for r in [g, *g["rows"]]}
    for path in papers:
        d = load(path)
        resp = load(path.with_suffix(".reply"))
        c = calls.pop((d["id"], d["turn"]))
        check(
            d == resp["debit"]
            and d["request"] == c["request"]
            and d["model"] == expected[d["id"]]
            and d["binding"] == book.binding
            and resp["reply"] == c["reply"]
            and resp["us"] == c["us"],
            "mismatched physical receipt",
        )
    check(not calls, "unmatched expense")


def material():
    public = bank()
    sources = read(HERE / "investigation/tools.json")
    check(set(sources) == {k for k in public if k.startswith("b")}, "unexpected source bank")
    for k, t in sources.items():
        check(set(t) == set(public[k]["sources"]) and t, "unexpected read-only source")
    return public, sources


def collect():
    with exclusive():
        check(not RECORDS.exists(), "collection already closed")
        s = locked()
        public, sources = material()
        book = open_book(s)
        batches = LIVE / "groups"
        batches.mkdir(exist_ok=True)
        clock = LIVE / "started.json"
        if not clock.exists():
            save(clock, dict(at=now(), seal=digest(s)))
        check(load(clock)["seal"] == digest(s), "different run")
        guard = Lock()
        stop = Event()
        failures = dict.fromkeys(MODELS, 0)

        def execute(g):
            dest = batches / (g["id"] + ".json")
            if dest.exists():
                return load(dest)
            if stop.is_set():
                raise Stop("collection paused")

            def ask(uid, turn, q):
                if stop.is_set():
                    raise Stop("no further dispatch")
                c = book.ask(dict(id=uid, model=g["model"]), turn, q)
                reason = c["reply"].get("error", "ok")
                with guard:
                    m = g["model"]
                    failures[m] = failures[m] + 1 if reason.startswith("http-") else 0
                    if failures[m] >= 2 or reason in ("http-401", "http-403"):
                        stop.set()
                    print(book.count, uid[:6], turn, reason, book.tokens, flush=True)
                return c

            try:
                record = play(g, public[g["task"]], sources.get(g["task"], {}), ask)
                save(dest, record)
                return record
            except BaseException:
                stop.set()
                raise

        groups = s["groups"]
        records = []
        with ExitStack() as stack:
            pools = {m: stack.enter_context(ThreadPoolExecutor(WORKERS)) for m in MODELS}
            for block in (
                groups[:2],
                groups[2:8],
                [g for g in groups if g["rep"] == 1],
                [g for g in groups if g["rep"] == 2],
            ):
                jobs = [pools[g["model"]].submit(execute, g) for g in block]
                records.extend(f.result() for f in jobs)
                check(not stop.is_set(), "collection stopped")
                print("groups", len(records), "of", len(groups), "charges", book.count, flush=True)
        check(locked() == s, "changed during collection")
        archive = dict(
            seal=digest(s),
            started=load(clock)["at"],
            ended=now(),
            charged=book.count,
            records=records,
        )
        reconcile(s, book, archive)
        save(RECORDS, archive)
        print("closed", book.count, digest(archive))


def verify(export=False):
    """Recompute all prompt hashes, guest observations and local effects without the provider."""
    s = locked()
    archive = load(RECORDS)
    calls = account(s, archive)
    public, tools = material()

    def one(pair):
        g, old = pair
        return replay(g, public[g["task"]], tools.get(g["task"], {}), old)

    with ThreadPoolExecutor(4) as pool:
        groups = list(pool.map(one, zip(s["groups"], archive["records"], strict=True)))
    masked = anonymous(s["groups"], groups)
    a = [r for r in masked if r["task"].startswith("k")]
    b = [r for r in masked if not r["task"].startswith("k")]
    check(len(masked) == len({r["id"] for r in masked}) == 176 and len(a) == 8, "distinct paths")
    if export:
        LIVE.mkdir(exist_ok=True, parents=True)
        for dest, rows in ((BLIND, b), (ANCHOR, a)):
            if not dest.exists():
                save(dest, rows)
            check(load(dest) == rows, "anonymous export drift")
    print(
        "replayed",
        len(calls),
        "physical calls, distinct paths",
        len(masked),
        "anonymous",
        digest(b),
    )
    return masked
