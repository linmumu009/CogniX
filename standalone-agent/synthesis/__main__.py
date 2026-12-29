"""Offline, single-step decisions. Supply a new file to save a proposal receipt."""

from __future__ import annotations

import argparse
from pathlib import Path

from adaptive_study import schedule
from discovery.agent import Agent
from discovery.record import encode, load, save
from inquiry.records import check
from .agent import Desktop
from .projection import Selective


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("brief", type=Path)
    p.add_argument("--archive", type=Path)
    p.add_argument("--receipts", type=Path)
    p.add_argument(
        "--propose-to",
        type=Path,
        help="append a local or explicitly authorized proposal to a new receipt list",
    )
    p.add_argument(
        "--cognix", action="store_true", help="allow at most one request if local search fails"
    )
    p.add_argument("--ledger", type=Path)
    p.add_argument("--commit-to", type=Path)
    p.add_argument("--prefixes", type=Path)
    a = p.parse_args()
    if a.cognix != bool(a.ledger) or a.cognix and not a.propose_to:
        p.error("external help needs --cognix, --ledger and --propose-to together")
    if a.propose_to and (
        a.propose_to.exists() or not a.propose_to.parent.is_dir() or a.commit_to or a.prefixes
    ):
        p.error("choose one proposal destination under an existing folder")
    owner = Agent.load(load(a.archive)) if a.archive else Agent()
    plan = schedule(owner, load(a.brief))
    brief = plan["brief"]
    evidence = load(a.receipts) if a.receipts else []
    check(type(evidence) is list, "expected an array")
    s = owner.begin(brief, evidence)
    broker = Selective(Desktop(a.ledger, plan) if a.cognix else None)
    if a.propose_to:
        q = s.decide()
        check(q["status"] == "propose", "no pending proposal")
        response = broker.ask(brief["work"]["present"]["scope"], q["ticket"], q["rows"])
        s.receive({"ticket": q["ticket"], "result": response})
        save(a.propose_to, s.result()["receipts"])
    out = s.result()
    if a.prefixes:
        prefixes = load(a.prefixes)
        workers = s.assignments()
        check(type(prefixes) is list and len(workers) == len(prefixes), "one prefix per job")
        pending = []
        for w, values in zip(workers, prefixes):
            check(type(values) is list, "invalid readings")
            for y in values:
                w.add(y)
            k = w.next()
            pending.append({"scope": w.t.scope, "item": w.t.ids[k] if k is not None else None})
        out["next_items"] = pending
    if a.commit_to:
        owner.commit(s)
        save(a.commit_to, owner.export())
    plan.pop("brief")
    print(
        encode({"decision": out, "plan": plan, "sources": broker.history, "version": owner.version})
    )


if __name__ == "__main__":
    main()
