"""Find a lossless reduction on measured examples and transport ideas back to full words."""

from __future__ import annotations

from typing import Any

from discovery.features import Expr, export, load_expr, window, width
from discovery.operate import Proposer
from discovery.record import Data, digest, packet, reply
from .proposer import Proposals, plausible


def reduction(rows: list[list[Any]]) -> tuple[int, int] | None:
    """Test every cut keeping a prefix and suffix with total length n."""
    n = min(len(x) for x, y in rows)
    base = {x: y for x, y in rows if len(x) == n}
    if n > 7 or len(base) != 1 << n or len(base) == len(rows):
        return None
    for left in sorted(range(n + 1), key=lambda i: abs(2 * i - n)):
        if all(base[x[:left] + x[len(x) - n + left :]] == y for x, y in rows):
            return n, left
    return None


def lift(e: Expr, n: int, left: int, shift: int = 0) -> Any:
    """Eliminate a bound variable on the measured short domain. No ignored input is read."""

    def position(i: int) -> int:
        if not 0 <= i < n:
            raise ValueError("projection index")
        return i + 1 if i < left else i - n

    if isinstance(e, int):
        return position(e - 1 if e > 0 else n + e)
    if isinstance(e, str):
        j = shift + int(e[1]) - 1
        return position(j if e[0] == "i" else n - j - 1)
    op = e[0]
    if op in ("any", "all", "odd"):
        join = {"any": "or", "all": "and", "odd": "xor"}[op]
        parts = [lift(e[1], n, left, k) for k in range(1 + n - window(e[1]))]
        if not parts:
            raise ValueError("invalid projected width")
        while len(parts) > 1:
            parts = [
                [join, parts[i], parts[i + 1]] if i + 1 < len(parts) else parts[i]
                for i in range(0, len(parts), 2)
            ]
        return parts[0]
    return [op, *(lift(child, n, left, shift) for child in e[1:])]


def transport(result: Data, n: int, left: int) -> Data:
    if "error" in result:
        return result
    raised = []
    for raw in result["proposals"]:
        try:
            e = load_expr(raw)
            if width(e) <= n:
                comp = export(load_expr(lift(e, n, left)))
                if comp not in raised:
                    raised.append(comp)
        except ValueError:
            continue
    combined = raised + [t for t in result["proposals"] if t not in raised]
    return reply({**result, "proposals": combined[:8]})


class Selective:
    """Try local induction and its measured projections before requesting a proposal."""

    def __init__(self, provider: Proposer | None = None):
        self.provider = provider
        self.history: list[Data] = []

    def ask(self, task: str, ticket: str, rows: list[list[Any]]) -> Data:
        packet(rows)
        local = Proposals(combine_two=True)
        response = local.ask(task, ticket, rows)
        log = local.history[-1].copy()
        self.history.append(log)
        if response.get("proposals"):
            return response
        cut = reduction(rows)
        short = rows
        if cut:
            n, left = cut
            short = [p.copy() for p in rows if len(p[0]) == n]
            ticket = digest(["projection", ticket, n, left])
            secondary = local.ask(task, ticket, short)
            log.update(cut=list(cut), local_probe=local.history[-1])
            transported = transport(secondary, n, left)
            if plausible(rows, transported):
                log.update(source="projection")
                return transported
        if not self.provider:
            return response
        # Only ever send actual paid rows. The model never sees a projected
        # prediction, a trial label, evidence from another job or a future input.
        raw = reply(self.provider.ask(task, ticket, [p.copy() for p in short]))
        log.update(network_slot=True, source="proposal", sent=len(short), raw=raw)
        return transport(raw, *cut) if cut else raw
