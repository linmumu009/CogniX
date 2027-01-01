"""One pre-registered crossover. Only collect --cognix can spend a request."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
import secrets
from threading import Event, Lock

from discovery.record import digest, encode, load, save
from engineering.bridge import safe
from .ledger import Ledger, ROOT, LIVE, connections
from .protocol import CAP, MODELS, check, follow, masked, request, schedule, score

BATCH = ROOT / "batch"
PUBLIC = ROOT / "fixtures/public.json"
LOCKED = ("PROTOCOL.md", "protocol.py", "desktop.cjs", "ledger.py", "__main__.py",
          "analysis/PLAN.md", "fixtures/public.json", "fixtures/private.json",
          "judge/__init__.py", "judge/__main__.py")
STOP = {"bridge", "unresolved", "stale", "input", "redacted", "http-401", "http-403"}
BARRIER = 3  # workers per alias


def timestamp():
    return datetime.now(timezone.utc).isoformat()


def hashes():
    return {p: sha256((ROOT/p).read_text("utf-8").encode()).hexdigest() for p in LOCKED}


def freeze():
    check(not LIVE.exists() and not BATCH.exists(), "prior campaign present")
    public = load(PUBLIC)
    rows = [dict(id=secrets.token_hex(16), **t) for t in schedule()]
    for t in rows:
        request(public[t["task"]], t["arm"])
    seal = dict(frozen=timestamp(), hashes=hashes(), cap=CAP, rows=rows)
    BATCH.mkdir()
    save(BATCH/"seal.json", seal)
    print(digest(seal), len(rows), CAP)


def locked():
    seal = load(BATCH/"seal.json")
    check(seal["hashes"] == hashes() and seal["cap"] == CAP, "input drift")
    check([{k:v for k,v in t.items() if k != "id"} for t in seal["rows"]] == schedule(),
          "allocation drift")
    check(len(set(t["id"] for t in seal["rows"])) == len(seal["rows"]), "id reuse")
    return seal


def acquire(rows, public, ledger):
    stop = Event()
    mutex = Lock()
    bad = {m:0 for m in MODELS}

    def run(t):
        def ask(i, q):
            check(not stop.is_set(), "acquisition paused")
            response = ledger.ask(t, i, q)
            error = response["reply"].get("error", "")
            model = t["model"]
            with mutex:
                transport = error in {"transport", "timeout"} or error.startswith("http-")
                bad[model] = bad[model]+1 if transport else 0
                if error in STOP or bad[model] >= 2:
                    stop.set()
                print(ledger.count, t["id"][:6], i, error or "receipt", ledger.tokens, flush=True)
            return response
        return dict(id=t["id"], calls=follow(t, public, ask)["calls"])

    results = []
    with ExitStack() as stack:
        workers = {m:stack.enter_context(ThreadPoolExecutor(BARRIER)) for m in MODELS}
        # One first contact per alias. Synchronize between calibration and each repetition.
        for block in (rows[:2], rows[2:8],
                      [t for t in rows[8:] if t["rep"] == 1],
                      [t for t in rows[8:] if t["rep"] == 2]):
            futures = [workers[t["model"]].submit(run, t) for t in block]
            try:
                results.extend(f.result() for f in futures)
                check(not stop.is_set(), "stop condition reached")
            except BaseException:
                stop.set()
                raise
    return results


def reconstruct(seal, archive):
    check(archive["seal"] == digest(seal) and safe(archive), "receipt binding")
    public = load(PUBLIC)
    results = {}
    for t, row in zip(seal["rows"], archive["records"], strict=True):
        check(t["id"] == row["id"], "trial order")
        result = follow(t, public, lambda i, q: row["calls"][i])
        check(row["calls"] == result["calls"], "extra request")
        results[t["id"]] = result
    count = sum(len(r["calls"]) for r in results.values())
    check(count == archive["debited"] <= CAP, "budget drift")
    anon = [masked(t, results[t["id"]]) for t in seal["rows"]]
    return sorted(anon, key=lambda r:r["id"]), results


def collect(seal):
    check(not (BATCH/"records.json").exists(), "campaign closed")
    ledger = Ledger(LIVE, digest(seal), connections(MODELS), CAP)
    started = LIVE/"started.json"
    if not started.exists():
        save(started, timestamp())
    records = acquire(seal["rows"], load(PUBLIC), ledger)
    archive = dict(seal=digest(seal), started=load(started), finished=timestamp(),
                   debited=ledger.count, records=records)
    check(locked() == seal, "binding drift")
    anon, _ = reconstruct(seal, archive)
    save(BATCH/"records.json", archive)
    save(LIVE/"blind.json", anon)
    print("closed", ledger.count, len(anon))


def combine(seal, results, grades):
    private = load(ROOT/"fixtures/private.json")
    public = load(PUBLIC)
    indexed = {g["id"]:g for g in grades}
    check(len(grades) == len(indexed) and indexed.keys() == results.keys(), "incomplete scores")
    rows = []
    for t in seal["rows"]:
        uid, k = t["id"], t["task"]
        r, g = results[uid], indexed[uid]
        check(g["binding"] == digest([public[k], private[k]]) and
              g["version"] == (digest(r["files"]) if r["op"] == "submit" else None),
              "wrong test or file version")
        check(not set(t).intersection(g.keys()-{"id"}) and
              g["ok"] == (g["submitted"] and g["correct"]), "invalid score")
        rows.append(score(t, r, g))
    return rows


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    p = ap.add_subparsers(dest="op", required=True)
    p.add_parser("freeze")
    p.add_parser("collect").add_argument("--cognix", required=True, action="store_true")
    p.add_parser("mask").add_argument("output", type=Path)
    p.add_parser("join").add_argument("grades", type=Path)
    p.add_parser("verify")
    args = ap.parse_args()
    if args.op == "freeze":
        return freeze()
    seal = locked()
    if args.op == "collect":
        return collect(seal)
    anon, results = reconstruct(seal, load(BATCH/"records.json"))
    if args.op == "mask":
        return save(args.output, anon)
    if args.op == "join":
        grades = load(args.grades)
        scored = combine(seal, results, grades)
        save(BATCH/"grades.json", grades)
        save(BATCH/"scored.json", scored)
    else:
        from .judge import bank, grade
        archived = load(BATCH/"grades.json")
        def stable(rows):
            return [{k:v for k,v in row.items() if k != "elapsed_us"} for row in rows]
        check(stable(grade(anon, *bank())) == stable(archived), "judgment drift")
        check(combine(seal, results, archived) == load(BATCH/"scored.json"), "analysis drift")
    print("verified", len(anon), digest(anon))


if __name__ == "__main__":
    main()
