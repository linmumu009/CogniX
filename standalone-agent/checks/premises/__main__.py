"""Offline by default. No model connection is opened by replay or grading."""

import argparse
from . import ledger


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "command",
        choices=["verify", "tables", "seal", "collect", "archive", "physical", "grade", "cross"],
        nargs="?",
        default="verify",
    )
    parser.add_argument("--cognix", action="store_true")
    parser.add_argument("--max-calls", type=int)
    parser.add_argument("--create", action="store_true")
    a = parser.parse_args()
    if (a.command in ("seal", "collect")) != a.cognix:
        parser.error("explicit --cognix only for seal or collect")
    if (a.command == "collect") != (a.max_calls is not None):
        parser.error("explicit --max-calls only for collect")
    if a.create and a.command not in ("cross", "grade"):
        parser.error("--create only for grade or cross")
    if a.command == "seal":
        ledger.seal()
    elif a.command == "collect":
        ledger.collect(a.max_calls)
    elif a.command == "archive":
        ledger.archive()
    elif a.command == "physical":
        ledger.physical(ledger.records())
    else:
        from . import grading, fixtures, downstream

        if a.command == "cross":
            from checks.engineering_v8 import browser
            from checks.green_review.engines import Engines

            with browser() as (version, v8):
                print("browser", version, flush=True)
                grading.run(a.create, Engines(v8))
        else:
            if a.command == "verify":
                from checks.green_review.compatibility import publish_or_check

                publish_or_check(fixtures.VISIBLE, fixtures.collect(), False)
                publish_or_check(downstream.FILE, downstream.collect(), False)
            grading.run(a.create, tables=a.command == "tables")


if __name__ == "__main__":
    main()
