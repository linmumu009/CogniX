"""Offline field trial preflight, anonymous grading and deterministic replay."""
from argparse import ArgumentParser
from pathlib import Path
from time import perf_counter_ns

from discovery.record import digest, encode, load, save
from . import _grade, bank, check
from .preflight import engine, preflight


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, nargs="?")
    parser.add_argument("output", type=Path, nargs="?")
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--preflight", action="store_true")
    action.add_argument("--verify", action="store_true", help="replay and compare an existing score array")
    parser.add_argument("--v8", action="store_true", help="also check pass flags in offline Chromium")
    args = parser.parse_args()
    start = perf_counter_ns()
    if args.preflight:
        check(not args.source and not args.output, "preflight needs no paths")
    else:
        check(args.source and args.output, "anonymous input and score file required")
        check(args.verify or not args.output.exists(), "output must be new")
    tasks = bank()
    with engine(args.v8) as (runner, stats):
        if args.preflight:
            result = preflight(tasks, runner)
            reports = list(result["tasks"].values())
            stats.update(profiles=result["profiles"], tasks=len(reports), bank=result["bank"],
                         public=sum(t["public"] for t in reports),
                         hidden=sum(t["hidden"] for t in reports))
        else:
            rows = load(args.source)
            grades = _grade(rows, tasks, runner, workers=1 if args.v8 else 4)
            if args.verify:
                check(digest(grades) == digest(load(args.output)), "grade replay mismatch")
            else:
                save(args.output, grades)
            stats.update(rows=len(rows), verified=args.verify, scores=digest(grades))
    print(encode(dict(stats, elapsed_us=(perf_counter_ns()-start)//1000)))


if __name__ == "__main__":
    main()
