"""Run a migration against pinned local JS functions in isolated guest VMs."""
from argparse import ArgumentParser
from pathlib import Path

from deliberation.loop import Task
from deliberation.work import API, ENTRY, bodies, module
from discovery.record import digest, encode, load, save
from engineering.bridge import Book, connection
from engineering.workspace import revision
from integrated_agent.runtime import Runtime, probe
from ..protocol import Contract
from . import ConditionalAgent


def local_sources(data):
    alphabet, size = data["alphabet"], data["max_length"]
    if (not isinstance(alphabet, str) or not 1 <= len(alphabet) <= 256
            or type(size) is not int or not 0 <= size <= 128):
        raise ValueError("invalid input domain")

    def allowed(s):
        return len(s) <= size and all(c in alphabet for c in s)

    rt = Runtime()
    compiled, versions = {}, {}
    for name, body in data["sources"].items():
        if not bodies({"plan": {"op": "propose", "bodies": [body]}}):
            raise ValueError("invalid reference body")
        files = module(body)
        versions[name] = revision(files)
        compiled[name] = rt.compile(files, [ENTRY])
    task = Task(data["text"], tuple(data["public"]), (), digest(versions))
    scope = f"0 to {size} characters from this alphabet " + encode(alphabet)
    policy = Contract(task, versions.copy(), tuple(data["required"]), scope,
                      data["budget"], data["minimum"])
    if not all(allowed(r["input"]["s"]) for r in task.public):
        raise ValueError("public input outside domain")

    def lookup(name, x):
        if not allowed(x["s"]):
            raise ValueError("unauthorized observation")
        cell, = rt.run(compiled[name], [probe(API, x)])
        if "value" not in cell:
            raise ValueError("source failed in guest")
        return versions[name], cell["value"]["result"]

    return policy, allowed, lookup


def main():
    p = ArgumentParser(description=__doc__)
    p.add_argument("task", type=Path)
    p.add_argument("--out", type=Path, required=True)
    mode = p.add_mutually_exclusive_group(required=True)
    mode.add_argument("--script", type=Path)
    mode.add_argument("--cognix", action="store_true")
    p.add_argument("--max-calls", type=int)
    args = p.parse_args()
    if args.cognix and not 1 <= (args.max_calls or 0) <= 8:
        p.error("supply an authorized --max-calls between 1 and 8")
    if args.script and args.max_calls is not None:
        p.error("offline scripts determine the turn count")
    policy, allowed, lookup = local_sources(load(args.task))
    args.out.mkdir(parents=True, exist_ok=False)
    if args.script:
        plans = load(args.script)
        turns, it = len(plans), iter(plans)

        def decide(q):
            return {"plan": next(it)}
    else:
        turns = args.max_calls
        scope = dict(connection=connection(), call_cap=turns, token_stop=200000,
                     task=policy.binding(), conditional=True)
        save(args.out / "scope.json", scope)
        book = Book(args.out, scope, turns)

        def decide(q):
            return book.ask("conditional", 0, book.count, q)["reply"]

    folder = args.out / "task"
    result = ConditionalAgent(policy, allowed, lookup, folder).run(decide, turns)
    print(result["reason"], "turns", result["turns"], "reference calls", result["lookups"])
    if not result["submitted"]:
        raise SystemExit(1)
    print(folder / "src-copy" / ENTRY)


if __name__ == "__main__":
    main()
