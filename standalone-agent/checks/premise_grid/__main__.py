"""Offline by default. An explicit flag and finite allowance are necessary to send a request."""

import argparse
from . import ledger, grading, reference


def main():
    p = argparse.ArgumentParser()
    p.add_argument(
        "command",
        choices=["seal", "collect", "physical", "archive", "grade", "cross", "verify", "tables"],
        nargs="?",
        default="verify",
    )
    p.add_argument("--cognix", action="store_true")
    p.add_argument("--max-calls", type=int)
    p.add_argument("--create", action="store_true")
    a = p.parse_args()
    if (a.command == "collect") != a.cognix or (a.command == "collect") != (
        a.max_calls is not None
    ):
        p.error("only collect uses --cognix and --max-calls")
    if a.create and a.command not in ("grade", "cross"):
        p.error("not a publication")
    if a.command == "seal":
        ledger.seal()
    elif a.command == "collect":
        ledger.collect(a.max_calls)
    elif a.command == "archive":
        ledger.archive()
    elif a.command == "physical":
        ledger.physical(ledger.records())
    elif a.command == "cross":
        from checks.engineering_v8 import browser
        from checks.green_review.engines import Engines

        with browser() as (_, v8):
            engine = Engines(v8)
            reference.run(engine=engine)
            grading.run(a.create, engine=engine)
    else:
        if a.command == "verify":
            reference.run()
        grading.run(a.create, tables=a.command == "tables")


if __name__ == "__main__":
    main()
