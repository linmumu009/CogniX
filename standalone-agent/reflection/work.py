"""One independent entry point. Explicitly authorize a model only for unresolved work."""

from __future__ import annotations

from copy import deepcopy
from pathlib import Path
from typing import Any

from adaptive_study import clues, design, saving_bound
from discovery.features import Rule, load_expr
from discovery.operate import Observe, Proposer, operate
from discovery.record import Data, digest, reply
from relations.proposer import Focus
from relations.tiles import contract, factor
from short_table import suggest
from synthesis.agent import Desktop
from synthesis.projection import reduction, transport
from synthesis.proposer import plausible
from .agent import Agent


class LocalFirst(Focus):
    """All previous local paths, then index the measured table before buying advice."""

    def ask(self, task: str, ticket: str, rows: list[list[Any]]) -> Data:
        # Use the untouched local pipeline first. Calling it with no adviser
        # guarantees even a failed reduction cannot trigger a desktop request.
        local = Focus()
        result = local.ask(task, ticket, rows)
        info = local.history[-1]
        if not result.get("proposals"):
            tile = contract(rows)
            cut = reduction(rows)
            if tile:
                hints = suggest(tile.subset(rows))
                if hints:
                    ideas = factor(tile, rows, hints)
                    if ideas:
                        info.update(source="local_table", terms=hints)
                        result = reply({"proposals": ideas})
            if cut and not result.get("proposals"):
                n, left = cut
                hints = suggest([row for row in rows if len(row[0]) == n])
                trial = transport({"proposals": hints}, n, left)
                if plausible(rows, trial):
                    info.update(source="local_projection", terms=hints)
                    result = trial
        if self.adviser is not None and not result.get("proposals"):
            # Delegate through the identical bounded, recorded question contract.
            return super().ask(task, ticket, rows)
        self.history.append(info)
        return result


def prepare(owner: Agent, request: Data) -> Data:
    """Preserve the earlier intervention policy while using the verified latest receipt."""
    state = owner.begin(request).result()
    b = deepcopy(request)
    plan: Data = {
        "brief": b,
        "parent": owner.version,
        "request": digest(request),
        "reason": "no_new_study",
        "positions": [],
    }
    if state["study_reason"] != "funded":
        return plan
    last = owner.latest_contradiction()
    plan["reason"] = "no_related_contradiction"
    if not last:
        return plan
    prior, report = last
    if prior["present"]["criterion"] != b["work"]["present"]["criterion"]:
        return plan
    base = report["tested"]
    rule = Rule(tuple(map(load_expr, base["features"])), tuple(base["table"]))
    grant = b["study"]
    explanations = clues(prior, report, rule, min(grant["widths"]))
    plan.update(reason="no_local_explanation", positions=list(explanations))
    if not explanations:
        return plan
    bound = min(grant["budget"], state["opportunity_ceiling"] - 1)
    proposed = design(rule, list(explanations), grant["widths"], bound)
    if not proposed:
        plan["reason"] = "no_affordable_cover"
        return plan
    fee = sum(1 << n for n in proposed[:3])
    benefits = [saving_bound(rule, i, v, b["work"]) for i, v in explanations.items()]
    plan.update(complete_cost=fee, conditional_bounds=benefits)
    if all(x is not None and x <= fee for x in benefits):
        grant.update(widths=[], budget=0, calls=0)
        plan["reason"] = "insufficient_return"
    elif proposed != sorted(grant["widths"]):
        grant["widths"] = proposed
        plan["reason"] = "changed_lengths"
    else:
        plan["reason"] = "already_covered"
    return plan


def work(
    owner: Agent,
    brief: Data,
    observer: Observe,
    *,
    provider: Proposer | None = None,
    ledger: Path | None = None,
) -> Data:
    if ledger is not None and provider is not None:
        raise ValueError("choose a single source of advice")
    plan = prepare(owner, brief)
    broker = LocalFirst(Desktop(ledger, plan) if ledger is not None else provider)
    session = owner.begin(plan["brief"])
    out = operate(session, observer, broker)
    if out["status"] == "settled":
        owner.commit(session)
        remote = sum(d["network_slot"] for d in broker.history)
        slots = len(broker.history)
        out.update(
            requested=remote, net_cost=out["total"] - (slots - remote) * brief["study"]["price"]
        )
    return {
        "decision": out,
        "plan": plan,
        "sources": broker.history,
        "version": owner.version,
        "concerns": owner.concerns(),
    }
