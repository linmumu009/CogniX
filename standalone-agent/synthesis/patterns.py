"""Induce short variable-length tests by forgetting parts of measured windows."""

from __future__ import annotations

from itertools import product
from typing import Any

from discovery.features import Expr, export, load_expr, size


def combine(literals: list[Any]) -> Any:
    if len(literals) == 1:
        return literals[0]
    k = len(literals) // 2
    return ["and", combine(literals[:k]), combine(literals[k:])]


def expression(pattern: str, quantifier: str) -> Expr:
    literals = []
    for i, bit in enumerate(pattern, 1):
        if bit != "?":
            ref = f"i{i}"
            literals.append(ref if bit == "1" else ["not", ref])
    return load_expr([quantifier, combine(literals)])


def columns(rows: list[list[Any]]) -> tuple[dict[str, int], dict[str, int]]:
    """A pattern can constrain its ends and any subset of the intermediate symbols."""
    some: dict[str, int] = {}
    parity: dict[str, int] = {}
    maximum = min(6, min(len(x) for x, y in rows))
    for n in range(2, maximum + 1):
        for mask in product((0, 1), repeat=n - 2):
            for i, (x, y) in enumerate(rows):
                for k in range(len(x) - n + 1):
                    literal = x[k : k + n]
                    word = "".join(c if flag else "?" for c, flag in zip(literal, (1, *mask, 1)))
                    some[word] = some.get(word, 0) | (1 << i)
                    parity[word] = parity.get(word, 0) ^ (1 << i)
    return some, parity


def candidates(rows: list[list[Any]]) -> dict[int, Expr]:
    result: dict[int, Expr] = {}
    full = (1 << len(rows)) - 1
    for op, lookup in zip(("any", "odd"), columns(rows)):
        for pat, mask in lookup.items():
            if mask in (0, full):
                continue
            e = expression(pat, op)
            key = min(mask, mask ^ full)
            if key not in result or size(e) < size(result[key]):
                result[key] = e
    return result


def discover(rows: list[list[Any]], *, combine_two: bool = False) -> tuple[list[Any], int]:
    """Prefer a single separator. The optional control also tries every pair of masks."""
    full = (1 << len(rows)) - 1
    target = sum(y << i for i, (x, y) in enumerate(rows))
    maps = candidates(rows)
    canonical = min(target, full ^ target)
    if canonical in maps:
        return [export(maps[canonical])], len(maps)
    tried = len(maps)
    best = None
    limit = 1000
    if combine_two:
        ordered = sorted(maps, key=lambda k: size(maps[k]))
        for j, x in enumerate(ordered):
            for y in ordered[j + 1 :]:
                length = size(maps[x]) + size(maps[y])
                if length >= limit:
                    break
                tried += 1
                parts = (x & y, x & ~y, y & ~x, full & ~(x | y))
                if all(p and not (p & target and p & ~target) for p in parts):
                    limit = length
                    best = (maps[x], maps[y])
    return (list(map(export, best)) if best else []), tried
