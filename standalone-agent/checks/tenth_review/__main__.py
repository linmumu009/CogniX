"""Offline review. Never imports a key, starts a client or calls a model."""
from __future__ import annotations
from argparse import ArgumentParser
from .account import account, HERE, publish
from .replay import replay
from .grading import evaluate
from .paired import analyze
from .mechanisms import analyze as mechanisms
from .operations import recover, timing
from .coverage import audit


def main():
    p = ArgumentParser()
    p.add_argument(
        "job",
        nargs="?",
        default="account",
        choices=["account", "replay", "grade", "compare", "stress", "timing", "coverage"],
    )
    p.add_argument("--create", action="store_true", help="publish new analysis; never overwrite")
    p.add_argument("--workers", type=int, choices=[1, 2, 3, 4], default=2)
    args = p.parse_args()
    if args.job == "account":
        result = account()
        publish(HERE / "account.json", result, args.create)
        print(result)
    elif args.job == "replay":
        result = replay(args.workers)
        publish(HERE / "replay.json", result, args.create)
        print(result)
    elif args.job in ("grade", "coverage"):
        from checks.engineering_v8 import browser

        with browser() as (version, v8):
            print("offline Chromium", version, flush=True)
            if args.job == "grade":
                data = evaluate(v8, args.create)
                print(len(data), "versions", sum(v["ok"] for v in data.values()), "qualified")
            else:
                audit(args.create, v8)
    elif args.job == "compare":
        data = analyze()
        publish(HERE / "paired.json", data, args.create)
        publish(HERE / "mechanisms.json", mechanisms(), args.create)
        for k, v in data["primary"]["totals"].items():
            print(k, *[v[c] for c in ["ok", "delivered", "escaped", "calls", "total_tokens"]])
    elif args.job == "stress":
        print(len(recover(args.create)), "recovery scenarios")
    elif args.job == "timing":
        print(timing(args.create))


if __name__ == "__main__":
    main()
