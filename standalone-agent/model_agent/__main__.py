"""Small file adapter. The authorized menu is visible, its answers stay local."""
from argparse import ArgumentParser
from pathlib import Path

from deliberation.loop import Task
from discovery.record import encode, load, save, digest
from engineering.bridge import Book, connection
from .loop import Agent
from .protocol import Contract


def from_file(data):
    sources = data["sources"]
    menu = sorted(next(iter(sources.values())).keys())
    public = tuple(data["public"])
    if any(sorted(table) != menu for table in sources.values()):
        raise ValueError("sources must cover the same menu")
    if any(r["input"]["s"] in menu for r in public):
        raise ValueError("overlap with public examples")
    versions = {name: digest(table) for name, table in sources.items()}
    task = Task(data["text"], public, (), digest(versions))
    policy = Contract(task, versions, tuple(data["required"]), "choose from " + encode(menu),
                      data["budget"], data.get("minimum", 0))

    def lookup(name, x):
        if x == public[0]["input"]:
            # A static table attests the supplied example, not a live service health check.
            return versions[name], public[0]["output"]
        return versions[name], sources[name][x["s"]]

    return policy, menu.__contains__, lookup


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("task", type=Path)
    parser.add_argument("--out", required=True, type=Path)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--script", type=Path, help="offline model decisions")
    source.add_argument("--cognix", action="store_true", help="use saved desktop model")
    parser.add_argument("--max-calls", type=int)
    args = parser.parse_args()
    policy, allowed, lookup = from_file(load(args.task))
    if args.cognix and not 1 <= (args.max_calls or 0) <= 8:
        parser.error("--cognix requires --max-calls between 1 and 8")
    if args.script and args.max_calls is not None:
        parser.error("--max-calls applies only to --cognix")
    if args.script:
        script = load(args.script)
        turns = len(script)
        responses = iter(script)

        def decide(q):
            return {"plan": next(responses)}
    else:
        turns = args.max_calls
        args.out.mkdir(parents=True, exist_ok=False)
        contract = dict(connection=connection(), call_cap=turns, token_stop=200000,
                        task=policy.binding())
        save(args.out / "scope.json", contract)
        book = Book(args.out, contract, turns)

        def decide(q):
            return book.ask("model", 0, book.count, q)["reply"]

    folder = args.out / "task" if args.cognix else args.out
    result = Agent(policy, allowed, lookup, folder).run(decide, turns)
    print(result["reason"], "turns", result["turns"], "reference calls", result["lookups"])
    if not result["submitted"]:
        raise SystemExit(1)
    print(folder / "src-copy" / "port.js")


if __name__ == "__main__":
    main()
