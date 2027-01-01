from argparse import ArgumentParser
from .campaign import collect, locked, replay, seal, CAP
from .services import NAMES


def main():
    parser = ArgumentParser(description="Paired migration study with sealed questions")
    commands = parser.add_subparsers(dest="op")
    commands.add_parser("seal")
    live = commands.add_parser("collect")
    live.add_argument("--cognix", action="store_true", required=True)
    live.add_argument("--max-calls", type=int, choices=[CAP], required=True)
    live.add_argument("--until", type=int, default=len(NAMES))
    commands.add_parser("replay").add_argument("--parallel", action="store_true")
    commands.add_parser("score").add_argument("--create", action="store_true")
    args = parser.parse_args()
    if args.op == "seal":
        seal()
    elif args.op == "collect":
        collect(args.max_calls, args.until)
    elif args.op == "replay":
        replay(args.parallel)
    elif args.op == "score":
        from .score import score

        score(args.create)
    else:
        print("protocol", locked())


if __name__ == "__main__":
    main()
