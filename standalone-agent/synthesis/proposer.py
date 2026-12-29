"""Select an information source with no access to answers beyond the authorized rows."""

from __future__ import annotations

from typing import Any

from discovery.features import Expr, fit, load_expr
from discovery.learning import offer_pool
from discovery.operate import Proposer
from discovery.record import Data, digest, packet, reply
from discovery.search import Search
from inquiry.records import check
from .patterns import discover


def plausible(rows: list[list[Any]], result: Data) -> bool:
    roots: list[Expr] = []
    for term in result.get("proposals", []):
        try:
            roots.append(load_expr(term))
        except ValueError:
            continue
    if not roots:
        return False
    pool = offer_pool(min(len(x) for x, y in rows), (), tuple(roots))
    return fit({x: y for x, y in rows}, pool) is not None


class Proposals:
    """No paid retry on the same question. Failure and local recovery have distinct origins."""

    def __init__(
        self,
        provider: Proposer | None = None,
        *,
        model_first: bool = False,
        combine_two: bool = False,
    ):
        check(not model_first or provider is not None, "missing authorized source")
        self.provider = provider
        self.model_first = model_first
        self.combine_two = combine_two
        self.history: list[Data] = []

    def ask(self, task: str, ticket: str, rows: list[list[Any]]) -> Data:
        packet(rows)
        entry: Data = {
            "key": digest([task, ticket, rows]),
            "network_slot": False,
            "search": 0,
            "invent": 0,
        }
        self.history.append(entry)

        def request() -> Data:
            assert self.provider is not None
            raw = reply(self.provider.ask(task, ticket, [p.copy() for p in rows]))
            entry.update(network_slot=True, raw=raw, source="proposal")
            return raw

        raw = None
        if self.model_first:
            raw = request()
            if plausible(rows, raw):
                return raw
        local = Search()
        small = local.ask(task, ticket, rows)
        entry["search"] = local.tried
        if small["proposals"]:
            entry.update(source="two_positions")
            return small
        extra, count = discover(rows, combine_two=self.combine_two)
        entry["invent"] = count
        if extra:
            entry.update(source="two_patterns" if len(extra) > 1 else "pattern")
            return reply({"proposals": extra})
        if raw is not None:
            return raw
        if self.provider is not None:
            return request()
        entry.update(source="unresolved")
        return {"proposals": []}
