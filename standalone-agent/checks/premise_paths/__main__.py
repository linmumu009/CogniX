import argparse
from . import ledger


def main():
    p = argparse.ArgumentParser()
    p.add_argument(
        "command",
        nargs="?",
        choices=("seal", "collect", "archive", "verify", "grade", "tables", "cross", "physical"),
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
        ledger.physical(*ledger.records())
    else:
        from . import grading

        if a.command == "cross":
            from checks.engineering_v8 import browser
            from checks.green_review.engines import Engines

            with browser() as (_, v8):
                grading.run(a.create, Engines(v8))
        else:
            grading.run(a.create, tables=a.command == "tables")


if __name__ == "__main__":
    main()
