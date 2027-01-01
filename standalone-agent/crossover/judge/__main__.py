"""Run from standalone-agent. Never append to or replace a result file."""
from argparse import ArgumentParser
from pathlib import Path
from time import perf_counter_ns

from discovery.record import encode, save
from . import bank, check, grade, preflight, read


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("source", nargs="?", type=Path)
    parser.add_argument("output", nargs="?", type=Path)
    parser.add_argument("--bank", type=Path)
    parser.add_argument("--preflight", action="store_true")
    args = parser.parse_args()
    start = perf_counter_ns()
    public, private = bank(args.bank)
    if args.preflight:
        check(not args.source and not args.output, "preflight takes no positional paths")
        result = preflight(public, private)
        print(encode(result))
    else:
        check(args.source and args.output and not args.output.exists(), "need input and new output")
        result = grade(read(args.source), public, private)
        save(args.output, result)
    print(encode(dict(count=len(result), elapsed_us=(perf_counter_ns()-start)//1000)))


if __name__ == "__main__":
    main()
