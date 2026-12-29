"""Public API for mixed relationships and evidence-preserving short questions."""

from __future__ import annotations

from pathlib import Path

from adaptive_study import schedule
from discovery.agent import Agent
from discovery.operate import Observe, Proposer, operate
from discovery.record import Data
from synthesis.agent import Desktop
from .proposer import Focus


def work(
    owner: Agent,
    brief: Data,
    observer: Observe,
    *,
    provider: Proposer | None = None,
    ledger: Path | None = None,
) -> Data:
    """Execute and commit one complete batch. Supplying a ledger enables desktop advice."""
    if provider is not None and ledger is not None:
        raise ValueError("choose one advice source")
    plan = schedule(owner, brief)
    broker = Focus(Desktop(ledger, plan) if ledger is not None else provider)
    session = owner.begin(plan["brief"])
    result = operate(session, observer, broker)
    if result["status"] == "settled":
        owner.commit(session)
        remote = sum(row["network_slot"] for row in broker.history)
        reserved = (len(broker.history) - remote) * plan["brief"]["study"]["price"]
        result.update(requested=remote, net_cost=result["total"] - reserved)
    return {"decision": result, "plan": plan, "sources": broker.history, "version": owner.version}
