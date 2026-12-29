"""Construct a bounded formula from a complete small set of measurements.

No oracle, unobserved labels, fitted templates or archived model suggestions are
needed. Local computation is explicitly limited to at most four input bits.
"""

from __future__ import annotations

from functools import lru_cache
from itertools import combinations
from typing import Any

from discovery.features import Expr, export, load_expr, size, value
from discovery.record import packet


@lru_cache(maxsize=3)
def _index(n: int) -> tuple[dict[int, Expr], tuple[int, ...]]:
    """Generate Boolean expressions bottom up, merging functional duplicates."""
    if not 2 <= n <= 4:
        raise ValueError("the local index is bounded to 2..4 bits")
    full = (1 << (1 << n)) - 1
    pool: dict[int, Expr] = {
        sum(((word >> k) & 1) << word for word in range(1 << n)): n - k for k in range(n)
    }

    def keep(mask: int, candidate: Expr) -> None:
        if mask not in (0, full) and (mask not in pool or size(candidate) < size(pool[mask])):
            pool[mask] = candidate

    for _ in range(3):
        previous = list(pool.items())
        for col, e in previous:
            keep(full ^ col, ("not", e))
        for (x, a), (y, b) in combinations(previous, 2):
            keep(x & y, ("and", a, b))
            keep(x | y, ("or", a, b))
            keep(x ^ y, ("xor", a, b))
    return pool, tuple(sorted(pool, key=lambda k: (size(pool[k]), k)))


def expression(n: int, target: int) -> tuple[Expr | None, int]:
    """Join two indexed columns using XOR. Leave room for negation and the window."""
    pool, ordered = _index(n)
    if target in pool:
        return pool[target], 0
    for count, x in enumerate(ordered, 1):
        if target ^ x in pool:
            candidate = ("xor", pool[x], pool[target ^ x])
            if size(candidate) <= 23:
                return candidate, count
    return None, len(ordered)


def suggest(rows: list[list[Any]]) -> list[Any]:
    rows = sorted(packet(rows))
    n = len(rows[0][0])
    if not 2 <= n <= 4 or len(rows) != (1 << n) or any(len(x) != n for x, y in rows):
        return []
    ys = [y for _, y in rows]
    if len(set(ys)) < 2:
        return []
    code = sum(y << i for i, y in enumerate(ys))
    full = (1 << len(rows)) - 1
    results = []
    for key in (code, full ^ code):
        expr, _ = expression(n, key)
        if expr is not None:
            e = load_expr(export(expr))
            if any(value(e, x) != (y ^ int(code != key)) for x, y in rows):
                raise AssertionError("invalid factored table")
            results.append(e)
    return [export(e) for e in sorted(results, key=size)]
