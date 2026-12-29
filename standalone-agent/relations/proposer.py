"""Choose a small question instead of asking a provider to solve the whole task."""

from __future__ import annotations

from typing import Any

from discovery.operate import Proposer
from discovery.record import Data, digest, reply
from synthesis.projection import Selective
from .pairs import separate, vocabulary
from .tiles import contract, factor


class Focus(Selective):
    def __init__(self, provider: Proposer | None = None):
        super().__init__()
        self.adviser = provider

    def ask(self, task: str, ticket: str, rows: list[list[Any]]) -> Data:
        decision = super().ask(task, ticket, rows)
        log = self.history[-1]
        if decision.get("proposals"):
            return decision
        basis = vocabulary(rows)
        roots, count = separate(rows, basis)
        log.update(columns=len(basis), pairs=count)
        if roots:
            log.update(source="mixed")
            return reply({"proposals": roots})
        tile = contract(rows)
        if tile:
            log.update(width=tile.length, folds=list(tile.folds))
            proposal = factor(tile, rows)
            if proposal:
                log.update(source="local_scan")
                return reply({"proposals": proposal})
        if self.adviser is None:
            return decision
        short = tile.subset(rows) if tile else [p.copy() for p in rows]
        key = digest(["focus", ticket, log["key"], short])
        log.update(
            network_slot=True,
            source="contrast" if tile else "proposal",
            sent=len(short),
            payload=digest(short),
        )
        raw = reply(self.adviser.ask(task, key, short))
        log["raw"] = raw
        if not tile or "error" in raw:
            return raw
        raised = factor(tile, rows, raw["proposals"])
        if raised:
            log.update(source="assisted_scan")
        return reply({**raw, "proposals": raised})
