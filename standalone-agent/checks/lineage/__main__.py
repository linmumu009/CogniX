"""Replay by default. No path writes an existing record or opens a live route implicitly."""
from __future__ import annotations
import argparse
from discovery.record import digest
from . import grading, ledger


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument(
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
            "browser",
            "capture-browser",
        ],
    )
    cli.add_argument("--cognix", action="store_true")
    cli.add_argument("--max-calls", type=int)
    a = cli.parse_args()
    if (a.action in ("seal", "collect")) != a.cognix or (a.max_calls is not None) != (
        a.action == "collect"
    ):
        cli.error("seal/collect require --cognix and only collect requires --max-calls")
    if a.action == "seal":
        ledger.seal()
    elif a.action == "collect":
        ledger.collect(a.max_calls)
    elif a.action == "archive":
        ledger.archive()
    else:
        ledger.preflight()
        print("confirmed", digest(ledger.locked()), flush=True)
        if a.action in ("verify", "grade"):
            grading.run(create=a.action == "grade")
        elif a.action in ("browser", "capture-browser"):
            grading.browser_check(a.action == "capture-browser")


if __name__ == "__main__":
    main()
