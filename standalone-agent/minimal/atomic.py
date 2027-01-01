"""Local-only crash and race experiment. Only self-written JSON bundles in a private database."""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from itertools import product
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier
import json
import os
import subprocess
import sys

from .core import Intent, Ticket, assess, observe, stamp
from .store import Copy

HERE = Path(__file__).resolve().parent
INITIAL = {"left": "2", "right": "1"}
CANDIDATE = {"left": "4", "right": "6"}
OTHER = {"left": "6", "right": "4"}
BASE = Ticket(
    "sum",
    1,
    stamp(INITIAL),
    "two numbers adding to ten",
    "integer addition",
    (("sum", "10"),),
    frozenset({"model", "verify", "publish"}),
)
CUTS = ("before", "between", "sealed", "after")
UPDATES = ("unchanged", "revoke", "external", "rule", "aba")
CRASH = 71


def need(value, reason):
    if not value:
        raise ValueError(reason)


def attempt(files, ticket=BASE):
    intent = Intent(ticket.key, stamp(files), "submit")
    facts = [observe(ticket, files, "sum", str(sum(map(int, files.values()))))]
    need(assess(ticket, intent, facts).action == "commit", "fixture failed")
    return intent, facts


def worker(path, cut):
    db = Copy(path)
    ticket, files, approval = db.read()
    need(
        cut in CUTS
        and (replace(ticket, workspace=BASE.workspace), files, approval) == (BASE, INITIAL, None),
        "not this test copy",
    )
    intent, facts = attempt(CANDIDATE, ticket)

    def stop(point):
        if point == cut:
            os._exit(CRASH)

    db.commit(intent, CANDIDATE, facts, cut=stop)
    raise RuntimeError("fault not reached")


def count(db):
    with db.connection() as con:
        return con.execute("SELECT count(*) FROM applied").fetchone()[0]


def interruption(path, cut, change):
    db = Copy.start(path, BASE, INITIAL)
    intent, facts = attempt(CANDIDATE, db.read()[0])
    child = subprocess.run(
        [sys.executable, "-X", "utf8", "-B", "-S", "-m", "minimal.atomic", str(path), cut],
        cwd=HERE.parent,
        stdin=subprocess.DEVNULL,
        timeout=30,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    need(child.returncode == CRASH, "unexpected worker exit")
    # Only after joining the sole writer can a local absence be treated as final.
    applied = cut == "after"
    prior = CANDIDATE if applied else INITIAL
    need(db.read()[1] == prior and count(db) == int(applied), "partial effect")
    need(db.status(intent).action == ("done" if applied else "hold"), "missing receipt")
    if change == "revoke":
        db.revise(rights=BASE.rights - {"publish"})
    if change in ("external", "aba"):
        db.revise(files=OTHER)
        if change == "aba":
            db.revise(files=prior)
    if change == "rule":
        db.revise(checks=(("sum", "11"),))
    before = db.read()
    resumed = db.status(intent)
    retried = False
    if resumed.reason == "no_receipt":
        now = db.read()[0]
        resumed = assess(now, intent, facts)
        if resumed.action == "commit":
            retried = True
            resumed = db.commit(intent, CANDIDATE, facts)
    if change == "unchanged":
        need(
            resumed.action == "done" and retried != applied and count(db) == 1,
            "lost release or resend",
        )
        need(db.read()[1] == CANDIDATE and db.read()[0].epoch == 2, "wrong final bytes")
    else:
        need(
            resumed.action == "refresh" and not retried and db.read() == before,
            "wrong claim or stale write",
        )
        need(count(db) == int(applied), "duplicate effect")
    # Also attack the store directly, bypassing the earlier check.
    stale = db.read()
    duplicate = db.commit(intent, CANDIDATE, facts)
    need(
        duplicate.action == ("done" if change == "unchanged" else "refresh")
        and db.read() == stale
        and count(db) == int(applied or retried),
        "admission not atomic",
    )
    return dict(
        cut=cut,
        change=change,
        applied_at_exit=applied,
        retried=retried,
        result=resumed.reason,
        effects=count(db),
    )


def concurrent(path, same):
    db = Copy.start(path, BASE, INITIAL)
    original = db.read()[0]
    barrier = Barrier(2, timeout=15)

    def submit(files):
        intent, facts = attempt(files, original)
        barrier.wait()
        return db.commit(intent, files, facts)

    with ThreadPoolExecutor(2) as workers:
        replies = list(workers.map(submit, [CANDIDATE, CANDIDATE if same else OTHER]))
    reasons = sorted(r.reason for r in replies)
    need(reasons == ["committed", "confirmed" if same else "other_candidate"], "unexpected race")
    ticket, final, _ = db.read()
    need(final in (CANDIDATE, OTHER) and ticket.epoch == 2 and count(db) == 1, "double commit")
    need(db.status(attempt(final, original)[0]).reason == "confirmed", "stored winner mismatch")
    return dict(same=same, reasons=reasons, effects=count(db))


def experiment():
    with TemporaryDirectory() as tmp:
        cases = list(product(CUTS, UPDATES))
        with ThreadPoolExecutor(3) as pool:
            runs = list(
                pool.map(lambda c: interruption(Path(tmp) / ("-".join(c) + ".db"), *c), cases)
            )
        races = [concurrent(Path(tmp) / f"race-{i}.db", bool(i % 2)) for i in range(20)]
    return dict(interruptions=runs, races=races)


if __name__ == "__main__":
    if len(sys.argv) == 3:
        worker(Path(sys.argv[1]), sys.argv[2])
    elif len(sys.argv) == 1:
        data = experiment()
        need(data == json.loads((HERE / "atomic.json").read_bytes()), "evidence changed")
        print(
            "verified", len(data["interruptions"]), "interruptions and", len(data["races"]), "races"
        )
    else:
        raise SystemExit("run without arguments")
