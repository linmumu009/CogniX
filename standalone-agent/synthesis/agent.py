"""Compose the registered agent with local synthesis and optional model advice."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from adaptive_study import schedule
from discovery.agent import Agent
from discovery.operate import Observe, Proposer, operate
from discovery.record import Data, digest
from .projection import Selective


class Desktop:
    """Lazy: even reading the profile requires an unresolved local question."""

    def __init__(self, root: Path, plan: Data):
        self.root = root
        self.contract = digest(plan)
        self.limit = plan["brief"]["study"]["calls"]

    def ask(self, task: str, ticket: str, rows: list[list[Any]]) -> Data:
        from discovery.online import Ledger, connection

        ledger = Ledger(self.root, connection()["route"], self.contract, self.limit, 1)
        return ledger.ask(task, ticket, rows)


def work(
    owner: Agent,
    brief: Data,
    observer: Observe,
    *,
    provider: Proposer | None = None,
    ledger: Path | None = None,
) -> Data:
    """Execute one authorized brief. Default to local-only suggestions."""
    if provider is not None and ledger is not None:
        raise ValueError("choose one proposal source")
    plan = schedule(owner, brief)
    broker = Selective(Desktop(ledger, plan) if ledger is not None else provider)
    session = owner.begin(plan["brief"])
    r = operate(session, observer, broker)
    if r["status"] == "settled":
        owner.commit(session)
        price = plan["brief"]["study"]["price"]
        local = sum(not row["network_slot"] for row in broker.history)
        r["net_cost"] = r["total"] - local * price
        r["requested"] = len(broker.history) - local
    return {"decision": r, "plan": plan, "sources": broker.history, "version": owner.version}
