"""Offline replay unless a new study is explicitly authorized and open."""
from __future__ import annotations
import argparse
from . import ledger, grading, summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "action",
        nargs="?",
        default="verify",
        choices=[
            "seal",
            "check",
            "collect",
            "archive",
            "grade",
            "verify",
            "tables",
            "browser",
            "capture-browser",
        ],
    )
    parser.add_argument("--cognix", action="store_true")
    parser.add_argument("--max-calls", type=int)
    args = parser.parse_args()
    a = args.action
    if (a in ("seal", "collect")) != args.cognix or (a == "collect") != (
        args.max_calls is not None
    ):
        parser.error("only seal/collect require --cognix, only collect requires --max-calls")
    if a == "seal":
        ledger.seal()
    elif a == "collect":
        ledger.collect(args.max_calls)
    elif a == "archive":
        ledger.archive()
    elif a == "tables":
        summary.tables()
    else:
        ledger.locked()
        ledger.preflight()
        print("conditions verified", flush=True)
        if a in ("verify", "grade"):
            grading.run(a == "grade")
        elif a in ("browser", "capture-browser"):
            grading.second(a == "capture-browser")


if __name__ == "__main__":
    main()
