"""Find a finite local question whose translated copies explain longer observations."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Iterable

from discovery.features import (
    Expr,
    Rule,
    component,
    export,
    fit,
    load_expr,
    local,
    size,
    value,
    width,
)
from discovery.learning import offer_pool
from synthesis.projection import lift
from .pairs import Basis, Rows, add, separate, vocabulary


@dataclass(frozen=True)
class Tile:
    length: int
    folds: tuple[str, ...]

    def subset(self, rows: Rows) -> Rows:
        return sorted([row.copy() for row in rows if len(row[0]) == self.length])


def contract(rows: Rows) -> Tile | None:
    """A complete measured table must explain *all* paid longer words by translation."""
    n = min(len(x) for x, _ in rows)
    if not 2 <= n <= 6:
        return None
    table = {x: y for x, y in rows if len(x) == n}
    if len(table) != 1 << n or len(set(table.values())) != 2 or len(rows) == len(table):
        return None
    modes = ["any", "all", "odd", "even"]
    for x, y in rows:
        if len(x) == n:
            continue
        votes = [table[x[i : i + n]] for i in range(len(x) + 1 - n)]
        possible = {
            "any": any(votes),
            "all": all(votes),
            "odd": sum(votes) % 2,
            "even": 1 - votes.count(0) % 2,
        }
        modes = [op for op in modes if possible[op] == y]
        if not modes:
            return None
    return Tile(n, tuple(modes))


def bind(term: Expr, n: int) -> Any:
    """A fixed reference in the small problem becomes a fresh bound variable."""
    if isinstance(term, int):
        if not 1 <= term <= n:
            raise ValueError("not a position on the short table")
        return f"i{term}"
    if isinstance(term, str):
        raise ValueError("unbound term")
    return [term[0], *(bind(t, n) for t in term[1:])]


def compact(e: Expr, invert: bool, depth: int = 5) -> Expr | None:
    """Move negations before inserting a binder, without relaxing any size limit."""

    @lru_cache(maxsize=None)
    def best(t: Expr, neg: bool, left: int) -> Expr | None:
        if left < 0:
            return None
        if isinstance(t, int):
            return (("not", t) if left else None) if neg else t
        if not isinstance(t, tuple):
            raise ValueError("expected a finite Boolean formula")
        if t[0] == "not":
            return best(t[1], not neg, left)
        if t[0] not in ("and", "or", "xor"):
            raise ValueError("expand scans before simplification")
        choices: list[Expr] = []
        if left:
            k = best(t, not neg, left - 1)
            if k is not None:
                choices.append(("not", k))
            op = t[0]
            if op == "xor":
                signs = [(False, neg), (True, not neg)]
            else:
                if neg:
                    op = "and" if op == "or" else "or"
                signs = [(neg, neg)]
            for i, j in signs:
                a, b = best(t[1], i, left - 1), best(t[2], j, left - 1)
                if a is not None and b is not None:
                    choices.append((op, a, b))
        return min(choices, key=size, default=None)

    return best(e, invert, depth)


def compile_tile(tile: Tile, rows: Rows, expressions: Iterable[Expr]) -> list[Any]:
    """The final learner chooses polarity. The window must retain the exact span."""
    n = tile.length
    short = tile.subset(rows)
    found: dict[Expr, None] = {}
    for e in expressions:
        try:
            flat = load_expr(lift(e, n, n))
            directions = {value(flat, x) ^ y for x, y in short}
            if len(directions) != 1:
                continue
            reverse = bool(directions.pop())
        except ValueError:
            continue
        for mode in tile.folds:
            op = mode
            signs = (False, True) if mode in ("any", "all") else (reverse != (mode == "even"),)
            for sign in signs:
                pad = width(flat) != n
                small = compact(flat, sign, 4 if pad else 5)
                if small is None:
                    continue
                body = bind(small, n)
                if pad:
                    # Dropping the final reference would add a spurious window.
                    body = ["and", body, ["or", f"i{n}", ["not", f"i{n}"]]]
                if mode in ("odd", "even"):
                    op = "odd"
                else:
                    op = mode if reverse == sign else ("all" if mode == "any" else "any")
                try:
                    expr = load_expr([op, body])
                    if len({value(expr, x) ^ y for x, y in rows}) == 1:
                        found[expr] = None
                except ValueError:
                    continue
    return [export(e) for e in sorted(found, key=lambda e: (size(e), repr(e)))[:8]]


def flatten(pool: Iterable[Expr], n: int) -> tuple[Expr, ...]:
    seen: dict[Expr, None] = {}
    for e in pool:
        if width(e) > n:
            continue
        try:
            seen[load_expr(lift(e, n, n))] = None
        except ValueError:
            continue
    return tuple(seen)


def factor(tile: Tile, rows: Rows, seeds: list[Any] | None = None) -> list[Any]:
    """Try local formulas first. Advice may supply missing terms, never a truth table."""
    n = tile.length
    short = tile.subset(rows)
    base: Basis = {}
    add(base, short, flatten(vocabulary(short).values(), n))
    samples = {x: y for x, y in short}
    found: list[Expr] = []

    def keep(r: Rule | None) -> None:
        if r is not None and (e := component(r)) is not None:
            found.append(e)

    roots: list[Expr] = []
    for raw in seeds or []:
        try:
            roots.append(load_expr(raw))
        except ValueError:
            pass
    if seeds is not None and not roots:
        return []
    pool = offer_pool(n, (), tuple(roots)) if roots else local(n)
    keep(fit(samples, pool))
    extra = flatten(pool, n)
    if roots:
        found.extend(extra)
    pair, _ = separate(short, base, extra if roots else None)
    if pair:
        keep(fit(samples, tuple(load_expr(e) for e in pair)))
    return compile_tile(tile, rows, found)
