"""Derive a binary question from future obligations, without a predicate catalogue."""

from __future__ import annotations

from itertools import combinations
from math import comb

from decision_agent.model import fields, integer

from .records import Data, History, Record, check, disjoint, group, shrink


class Exhausted(Exception):
    pass


def retain(raw: Data, *, limit: int = 20_000) -> Data:
    fields(raw, "retain", "task scope fields actions records lost")
    h = History.parse(raw)
    lost = integer(raw["lost"], "lost")
    n = len(h.columns)
    check(lost <= n, "丢失数量超过字段数")
    if h.missing:
        return h.incomplete()

    def unresolved(reason: str) -> Data:
        return {
            "status": "unknown",
            "reason": reason,
            "research": {"text": f"在 {len(h.records)} 条记录和 {comb(n, lost)} 种缺项下，哪些冲突可合并验证？"},
        }

    if comb(n, lost) * len(h.records) > 50_000:
        return unresolved("contexts")
    groups = []
    for erased in combinations(range(n), lost):
        keep = tuple(i for i in range(n) if i not in erased)
        for rows in group(h.records, keep).values():
            groups.append((erased, sorted(rows, key=lambda r: (r.x, r.ref))))

    def clash(rows: list[Record]) -> bool:
        return disjoint(r.ok for r in rows)

    nodes = sorted({r.x for r in h.records})
    clauses: dict[tuple[str, ...], Data] = {}
    steps = 0

    def color(tags: dict[str, int]) -> dict[str, int] | None:
        """Every witnessed conflict must see both bits. Try either orientation."""
        nonlocal steps
        steps += 1
        if steps > limit:
            raise Exhausted
        shortest = None
        for edge in clauses:
            fixed = {tags[x] for x in edge if x in tags}
            if len(fixed) == 2:
                continue
            remaining = [x for x in edge if x not in tags]
            if not remaining:
                return None
            if len(remaining) == 1:
                return color({**tags, remaining[0]: 1 - next(iter(fixed))})
            if shortest is None or len(remaining) < len(shortest):
                shortest = remaining
        if shortest is None:
            return {x: tags.get(x, 0) for x in nodes}
        x = shortest[0]
        for bit in (0, 1):
            choice = color({**tags, x: bit})
            if choice is not None:
                return choice
        return None

    def report(status: str) -> Data:
        return {
            "status": status,
            "contexts": len(groups),
            "search_steps": steps,
            "conflicts": list(clauses.values()),
        }

    # Initially forget everything. Add only genuine counterexamples to the
    # current partition, then try to satisfy all of them together.
    tags = dict.fromkeys(nodes, 0)
    while True:
        old = len(clauses)
        for erased, rows in groups:
            for bit in (0, 1):
                same = [r for r in rows if tags[r.x] == bit]
                if not same or not clash(same):
                    continue
                bad = shrink(same, clash)
                edge = tuple(sorted({r.x for r in bad}))
                clauses[edge] = {
                    "lost": [h.columns[i] for i in erased],
                    "records": [r.ref for r in bad],
                    "inputs": list(edge),
                }
                if len(edge) == 1:
                    return {
                        **report("impossible"),
                        "research": {
                            "kind": "capability" if len(bad) == 1 else "observation",
                            "records": clauses[edge]["records"],
                            "text": "没有行动通过这一条验收。还缺哪种做法？"
                            if len(bad) == 1
                            else f"原始输入 {edge[0]} 相同，增加记号也无效。还缺哪项交接前的观察？",
                        },
                    }
                if len(clauses) > 2_000:
                    return {**report("unknown"), **unresolved("constraints")}
        if len(clauses) == old:
            if not clauses:
                return report("enough")
            return {
                **report("split"),
                "question": {
                    "kind": "preserve",
                    "tags": tags,
                    "text": "交接前哪些输入应答 1，才能使每种缺项下都仍有共同合格行动？",
                },
            }
        try:
            candidate = color({nodes[0]: 0})
        except Exhausted:
            return {**report("unknown"), **unresolved("search")}
        if candidate is None:
            return {
                **report("impossible"),
                "research": {
                    "kind": "storage",
                    "text": f"这 {len(clauses)} 组冲突不能同时用一位记号分开。要保留多少种不同记号？",
                },
            }
        tags = candidate
