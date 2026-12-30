"""Default is offline. Never send model traffic from verification commands."""
from __future__ import annotations
import argparse
from . import ledger


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "action",
        choices=["calibrate", "seal", "check", "collect", "archive", "grade", "verify"],
        default="verify",
        nargs="?",
    )
    p.add_argument("--cognix", action="store_true")
    p.add_argument("--max-calls", type=int)
    p.add_argument("--workers", type=int, default=5, choices=range(1, 13))
    a = p.parse_args()
    if a.cognix != (a.action in ("seal", "collect")) or (a.max_calls is not None) != (
        a.action == "collect"
    ):
        p.error("only seal and collect require --cognix; only collect requires --max-calls")
    if a.action == "calibrate":
        print("validated", len(ledger.validated()), "pairs")
    elif a.action == "seal":
        ledger.seal()
    elif a.action == "check":
        ledger.verify()
    elif a.action == "collect":
        ledger.collect(a.max_calls)
    elif a.action == "archive":
        ledger.archive()
    else:
        from .grading import grade

        grade(a.workers, create=a.action == "grade")


if __name__ == "__main__":
    main()
