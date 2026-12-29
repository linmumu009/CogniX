"""Show a pending decision or consume one explicitly authorized model call."""

from __future__ import annotations

import argparse
from pathlib import Path
from typing import Sequence

from inquiry.records import check
from .agent import Agent
from .record import Data, digest, encode, load, save


def main(argv: Sequence[str] | None = None) -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("brief", type=Path, help="public work and study grants")
    p.add_argument("--archive", type=Path, help="previously committed agent")
    p.add_argument("--receipts", type=Path, help="current chronological JSON array of receipts")
    p.add_argument("--commit-to", type=Path, help="save a settled agent in a new file")
    p.add_argument("--prefixes", type=Path, help="inspect work in progress after dispatch")
    p.add_argument(
        "--cognix",
        action="store_true",
        help="authorize ONE pending proposal using the desktop profile",
    )
    p.add_argument("--ledger", type=Path, help="reuse this directory for all calls on this brief")
    p.add_argument(
        "--write-receipts", type=Path, help="save the additional model receipt in a new file"
    )
    a = p.parse_args(argv)
    if a.cognix:
        if not a.ledger or not a.write_receipts or a.prefixes or a.commit_to:
            p.error("--cognix requires --ledger and --write-receipts on a pending proposal")
        if a.write_receipts.exists() or not a.write_receipts.parent.is_dir():
            p.error("choose a new receipt file under an existing directory")
    elif a.ledger or a.write_receipts:
        p.error("online options require --cognix")
    agent = Agent.load(load(a.archive)) if a.archive else Agent()
    brief = load(a.brief)
    receipts = load(a.receipts) if a.receipts else []
    check(type(receipts) is list, "invalid receipt list")
    s = agent.begin(brief, receipts)
    if a.cognix:
        q = s.decide()
        check(q["status"] == "propose", "no pending proposal")
        from .online import Ledger, connection

        client = Ledger(
            a.ledger,
            connection()["route"],
            digest([agent.version, brief]),
            brief["study"]["calls"],
            1,
        )
        response = client.ask(brief["work"]["present"]["scope"], q["ticket"], q["rows"])
        s.receive({"ticket": q["ticket"], "result": response})
        save(a.write_receipts, s.result()["receipts"])
    out: Data = s.result()
    if a.prefixes:
        progress = load(a.prefixes)
        workers = s.assignments()
        check(type(progress) is list and len(workers) == len(progress), "one prefix per job")
        pending: list[Data] = []
        for worker, prefix in zip(workers, progress):
            check(type(prefix) is list, "invalid worker prefix")
            for value in prefix:
                worker.add(value)
            index = worker.next()
            pending.append(
                {
                    "scope": worker.t.scope,
                    "item": worker.t.ids[index] if index is not None else None,
                }
            )
        out["next_items"] = pending
    if a.commit_to:
        agent.commit(s)
        save(a.commit_to, agent.export())
        out["committed"] = agent.version
    print(encode(out))


if __name__ == "__main__":
    main()
