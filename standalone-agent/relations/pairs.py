"""Combine different sources of distinctions using exactly the measured truth columns."""

from __future__ import annotations

from itertools import combinations
from typing import Any, Iterable

from discovery.features import Expr, export, load_expr, local, size, value, width
from discovery.search import expressions
from synthesis.patterns import candidates

Rows = list[list[Any]]
Basis = dict[int, Expr]


def add(basis: Basis, rows: Rows, features: Iterable[Expr]) -> None:
    n = min(len(x) for x, y in rows)
    full = (1 << len(rows)) - 1
    for e in features:
        if width(e) > n:
            continue
        mask = sum(value(e, x) << i for i, (x, _) in enumerate(rows))
        key = min(mask, mask ^ full)
        if key and (key not in basis or size(e) < size(basis[key])):
            basis[key] = e


def fixed(n: int) -> Iterable[Expr]:
    """All nontrivial two-input Boolean partitions modulo complements and singletons."""
    refs = [*range(1, n + 1), *range(-1, -n - 1, -1)]
    for a, b in combinations(refs, 2):
        for op in ("and", "or", "xor"):
            yield load_expr([op, a, b])
        yield load_expr(["and", ["not", a], b])
        yield load_expr(["and", a, ["not", b]])


def vocabulary(rows: Rows) -> Basis:
    n = min(len(x) for x, y in rows)
    result = candidates(rows)
    add(result, rows, local(n))
    add(result, rows, fixed(min(n, 6)))
    add(result, rows, expressions())
    return result


def separate(
    rows: Rows, basis: Basis, extra: Iterable[Expr] | None = None
) -> tuple[list[Any], int]:
    """One column or two with all four cells supported. Extra restricts one operand."""
    full = (1 << len(rows)) - 1
    target = sum(y << i for i, (_, y) in enumerate(rows))
    root = min(target, full ^ target)
    if not root:
        return [], 0
    left: Basis = {}
    if extra is not None:
        add(left, rows, extra)
    else:
        left = basis
    if root in left:
        return [export(left[root])], 1
    count, limit = 0, 1000
    best: tuple[Expr, ...] = ()
    right = sorted(basis, key=lambda k: size(basis[k]))
    for i, x in enumerate(sorted(left, key=lambda k: size(left[k]))):
        for y in right[i + 1 :] if extra is None else right:
            length = size(left[x]) + size(basis[y])
            if length >= limit:
                break
            count += 1
            parts = (x & y, x & ~y, y & ~x, full & ~(x | y))
            if all(p and not (p & target and p & ~target) for p in parts):
                best = (left[x], basis[y])
                limit = length
    return list(map(export, best)), count
