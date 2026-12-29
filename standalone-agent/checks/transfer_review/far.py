"""Independent truth columns over all inputs, using one bit per word."""

from __future__ import annotations

from functools import lru_cache
from typing import Any

from discovery.features import load_expr, width
from discovery.record import Data
from ..discovery.worlds import Law


def mask(n: int) -> int:
    return (1 << (1 << n)) - 1


@lru_cache(maxsize=160)
def column(n: int, i: int) -> int:
    block = 1 << (n - i - 1)
    part = ((1 << block) - 1) << block
    width = block * 2
    while width < 1 << n:
        part |= part << width
        width *= 2
    return part


def span(t: Any) -> int:
    if isinstance(t, list):
        return max(map(span, t[1:]))
    return int(t[1]) if isinstance(t, str) else 0


def interpret(t: Any, n: int, offset: int = 0) -> int:
    if type(t) is int:
        return column(n, t - 1 if t > 0 else n + t)
    if isinstance(t, str):
        index = int(t[1]) - 1 + offset
        return column(n, index if t[0] == "i" else n - index - 1)
    op, expr, *more = t
    if op in ("any", "all", "odd"):
        v = mask(n) if op == "all" else 0
        for i in range(n + 1 - span(expr)):
            m = interpret(expr, n, i)
            v = (v | m) if op == "any" else (v & m) if op == "all" else v ^ m
        return v
    v = interpret(expr, n, offset)
    if op == "not":
        return mask(n) ^ v
    other = interpret(more[0], n, offset)
    return (v & other) if op == "and" else (v | other) if op == "or" else v ^ other


def table(rule: Data, n: int) -> int:
    cells = [mask(n)]
    for e in rule["features"]:
        x = interpret(e, n)
        cells = [part for cell in cells for part in (cell & ~x, cell & x)]
    return sum(c for c, y in zip(cells, rule["table"], strict=True) if y)


def labels(f: Law, n: int) -> int:
    data = bytearray(1 << (n - 3))
    for i in range(1 << n):
        data[i // 8] |= f(format(i, f"0{n}b")) << (i % 8)
    return int.from_bytes(data, "little")


def inspect(f: Law, rule: Data | None, responses: list[Data]) -> Data:
    truth = {n: labels(f, n) for n in (11, 12, 13, 14, 15, 16)}
    proposals = [e for r in responses for e in r["result"].get("proposals", [])]
    working = []
    for i, expr in enumerate(proposals):
        try:
            if width(load_expr(expr)) > 4:
                continue
        except ValueError:
            continue
        # Give the raw suggestion the benefit of a free choice of polarity.
        if any(
            all(interpret(expr, n) ^ truth[n] == (mask(n) if invert else 0) for n in truth)
            for invert in (False, True)
        ):
            working.append(i + 1)
    coverage = {str(n): (table(rule, n) ^ truth[n]).bit_count() for n in truth} if rule else {}
    return {
        "candidates": len(proposals),
        "direct": working,
        "errors": coverage,
        "examined": sum(1 << n for n in truth) if rule else 0,
        "exact": bool(rule and not any(coverage.values())),
    }
