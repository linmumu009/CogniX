"""Default: reproduce all outcomes from local receipts. Never calls a model implicitly."""

from __future__ import annotations

import argparse

from .analysis import verify
from .design import CALL_CAP
from .ledger import archive, live, seal, locked


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "action",
        nargs="?",
        choices=("verify", "seal", "collect", "archive", "report", "check"),
        default="verify",
    )
    parser.add_argument(
        "--cognix",
        action="store_true",
        help="authorize desktop configuration access for seal or live model use for collect",
    )
    parser.add_argument("--max-calls", type=int, default=0)
    parser.add_argument(
        "--workers", type=int, choices=range(1, 5), default=3, help="offline replay only"
    )
    args = parser.parse_args()
    if args.cognix != (args.action in ("seal", "collect")):
        parser.error("seal/collect require --cognix; other actions are offline")
    if args.action == "collect":
        if not 0 < args.max_calls <= CALL_CAP:
            parser.error("collect needs --max-calls in 1.." + str(CALL_CAP))
        live(args.max_calls)
    elif args.max_calls:
        parser.error("--max-calls is for collect only")
    elif args.action == "seal":
        seal()
    elif args.action == "archive":
        archive()
    elif args.action == "check":
        print(len(locked()["trials"]), "locked trials")
    else:
        verify(args.action == "report", args.workers)


if __name__ == "__main__":
    main()
