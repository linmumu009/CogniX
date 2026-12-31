"""Offline by default, including caller identification and fault simulations."""
import argparse
from . import evaluation, ledger


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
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
    p.add_argument("--cognix", action="store_true")
    p.add_argument("--max-calls", type=int)
    args = p.parse_args()
    a = args.action
    if (a == "collect") != args.cognix or args.cognix != (args.max_calls is not None):
        p.error("only collect needs --cognix and --max-calls")
    if a == "seal":
        ledger.seal()
    elif a == "collect":
        ledger.collect(args.max_calls)
    elif a == "archive":
        ledger.archive()
    elif a == "tables":
        evaluation.tables()
    else:
        ledger.locked()
        ledger.preflight()
        print("conditions verified", flush=True)
        if a != "check":
            evaluation.run(a in ("grade", "capture-browser"), a in ("browser", "capture-browser"))


if __name__ == "__main__":
    main()
