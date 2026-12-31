"""No desktop access without an explicit live command."""
from argparse import ArgumentParser
from discovery.record import digest
from .ledger import locked, live, seal, archive


def main():
    p = ArgumentParser()
    cmds = p.add_subparsers(dest="op")
    cmds.add_parser("seal")
    collect = cmds.add_parser("collect")
    collect.add_argument("--cognix", required=True, action="store_true")
    collect.add_argument("--max-calls", required=True, type=int)
    collect.add_argument("--until-block", type=int)
    cmds.add_parser("archive")
    args = p.parse_args()
    if args.op == "seal":
        seal()
    elif args.op == "collect":
        live(args.max_calls, args.until_block)
    elif args.op == "archive":
        archive()
    else:
        c = locked()
        print("protocol", digest(c), len(c["schedule"]), "trials")


if __name__ == "__main__":
    main()
