"""A small typed language for feature maps. No provider text is executed."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from itertools import combinations, permutations, product
from typing import Any, TypeAlias

from inquiry.records import check

Data = dict[str, Any]
Expr: TypeAlias = int | str | tuple[Any, ...]
Samples: TypeAlias = dict[str, int]
FOLDS = ("any", "all", "odd")
BINARY = ("and", "or", "xor")


def load_expr(raw: Any, *, depth: int = 0, moving: bool = False) -> Expr:
    check(depth <= 6, "expression too deep")
    if type(raw) is int:
        check(1 <= abs(raw) <= 32, "position out of range")
        return raw
    if isinstance(raw, str):
        check(
            moving and len(raw) == 2 and raw[0] in "ij" and raw[1] in "12345678",
            "invalid window reference",
        )
        return raw
    check(
        isinstance(raw, list) and len(raw) in (2, 3) and isinstance(raw[0], str), "bad expression"
    )
    op = raw[0]
    check(
        (op in BINARY and len(raw) == 3) or (op in FOLDS + ("not",) and len(raw) == 2),
        "bad operator",
    )
    check(not (op in FOLDS and moving), "nested scans")
    args = tuple(load_expr(v, depth=depth + 1, moving=moving or op in FOLDS) for v in raw[1:])
    if op in FOLDS:
        check(window(args[0]) > 0, "scan without a variable")
    if op in BINARY:
        args = tuple(sorted(args, key=repr))
    result = (op, *args)
    check(size(result) <= 25, "expression too large")
    return result


def export(expr: Expr) -> Any:
    return [expr[0], *(export(a) for a in expr[1:])] if isinstance(expr, tuple) else expr


@lru_cache(maxsize=4096)
def size(expr: Expr) -> int:
    return 1 + sum(map(size, expr[1:])) if isinstance(expr, tuple) else 1


@lru_cache(maxsize=4096)
def window(expr: Expr) -> int:
    if isinstance(expr, tuple):
        return max(map(window, expr[1:]))
    return int(expr[1]) if isinstance(expr, str) else 0


def width(expr: Expr) -> int:
    if isinstance(expr, tuple):
        return max(map(width, expr[1:]))
    return int(expr[1]) if isinstance(expr, str) else abs(expr)


def _eval(expr: Expr, x: str, offset: int) -> int:
    if isinstance(expr, int):
        return int(x[expr - 1 if expr > 0 else expr])
    if isinstance(expr, str):
        i = offset + int(expr[1])
        return int(x[i - 1 if expr[0] == "i" else -i])
    op, a, *rest = expr
    if op in FOLDS:
        votes = (_eval(a, x, t) for t in range(len(x) - window(a) + 1))
        if op == "odd":
            return sum(votes) % 2
        return int(any(votes) if op == "any" else all(votes))
    v = _eval(a, x, offset)
    if op == "not":
        return 1 - v
    w = _eval(rest[0], x, offset)
    return v & w if op == "and" else v | w if op == "or" else v ^ w


@lru_cache(maxsize=65536)
def value(expr: Expr, x: str) -> int:
    check(len(x) >= width(expr), "word shorter than feature")
    return _eval(expr, x, 0)


@dataclass(frozen=True)
class Rule:
    """The learner builds and fills its own feature table; a proposer has no write access."""

    features: tuple[Expr, ...]
    table: tuple[int, ...]

    def __post_init__(self) -> None:
        check(
            1 <= len(self.features) <= 3 and len(self.table) == 2 ** len(self.features),
            "incomplete rule",
        )
        check(
            set(self.table) == {0, 1} and all(type(y) is int for y in self.table),
            "constant or malformed outputs",
        )
        for e in self.features:
            check(load_expr(export(e)) == e, "noncanonical feature")

    @property
    def minimum(self) -> int:
        return max(map(width, self.features))

    def code(self, x: str) -> int:
        result = 0
        for e in self.features:
            result = result * 2 + value(e, x)
        return result

    def predict(self, x: str) -> int:
        return self.table[self.code(x)]

    def describe(self) -> Data:
        return {"features": list(map(export, self.features)), "table": list(self.table)}


def component(rule: Rule) -> Expr | None:
    """Reify a learned table as a bounded coordinate, without inventing missing cells."""
    if len(rule.features) == 1:
        # The coordinate and its negation determine the same partition.
        return rule.features[0]

    def expand(keys: tuple[Expr, ...], values: tuple[int, ...]) -> Expr:
        key, *rest = keys
        if not rest:
            return key if values[1] else ("not", key)
        tail = tuple(rest)
        mid = len(values) // 2
        a, b = values[:mid], values[mid:]
        if a == b:
            return expand(tail, a)
        if len(set(a)) == len(set(b)) == 1:
            return key if b[0] else ("not", key)
        if len(set(a)) == 1:
            part = expand(tail, b)
            return ("or", ("not", key), part) if a[0] else ("and", key, part)
        if len(set(b)) == 1:
            part = expand(tail, a)
            return ("or", key, part) if b[0] else ("and", ("not", key), part)
        lo = expand(tail, a)
        if all(u != v for u, v in zip(a, b)):
            return ("xor", key, lo)
        return ("or", ("and", ("not", key), lo), ("and", key, expand(tail, b)))

    k = len(rule.features)
    candidates = []
    for order in permutations(range(k)):
        table = tuple(
            rule.table[sum(bit << (k - 1 - index) for bit, index in zip(bits, order))]
            for bits in product((0, 1), repeat=k)
        )
        expr = expand(tuple(rule.features[i] for i in order), table)
        try:
            candidates.append(load_expr(export(expr)))
        except ValueError:
            continue
    return min(candidates, key=lambda e: (size(e), repr(e)), default=None)


def collision(samples: Samples, omit: int | None = None) -> list[str] | None:
    """All count-only programs collide if a pair at this width has opposite labels."""
    seen: dict[tuple[int, int], str] = {}
    for x, y in samples.items():
        k = (len(x), x.count("1") - (int(x[omit]) if omit is not None and omit < len(x) else 0))
        if k in seen and samples[seen[k]] != y:
            return [seen[k], x]
        seen[k] = x
    return None


def local(n: int) -> tuple[Expr, ...]:
    return (*range(1, n + 1), *range(-1, -n - 1, -1), ("any", "i1"), ("all", "i1"), ("odd", "i1"))


def variants(expr: Expr) -> set[Expr]:
    """Extract well-scoped components and rebind individual references on this agent."""
    results: set[Expr] = set()

    def replace(e: Expr, binder: str | None = None) -> list[Expr]:
        if isinstance(e, int):
            return [-e, ("not", e)]
        if isinstance(e, str):
            return [("j" if e[0] == "i" else "i") + e[1], ("not", e)]
        alts: list[Expr] = []
        if e[0] in FOLDS:
            binder = e[0]
        for i, child in enumerate(e[1:], 1):
            try:
                results.add(load_expr(export(child)))
            except ValueError:
                # A subpattern with a free index is reusable under its parent scan.
                if binder and isinstance(child, tuple) and window(child):
                    results.add(load_expr([binder, export(child)]))
            for replacement in replace(child, binder):
                alts.append((*e[:i], replacement, *e[i + 1 :]))
        return alts

    for candidate in replace(expr):
        try:
            results.add(load_expr(export(candidate)))
        except ValueError:
            pass
    return results


def fit(samples: Samples, features: tuple[Expr, ...]) -> Rule | None:
    """Minimum-description separating coordinates. Require support for every table cell."""
    if not samples or len(set(samples.values())) < 2:
        return None
    words = tuple(samples)
    n = min(map(len, words))
    ones = sum(v << i for i, v in enumerate(samples.values()))
    mask = (1 << len(words)) - 1
    distinct: dict[int, Expr] = {}
    for e in sorted(features, key=size):
        if width(e) > n:
            continue
        column = sum(value(e, x) << i for i, x in enumerate(words))
        if column not in (0, mask) and mask ^ column not in distinct:
            distinct.setdefault(column, e)
    best: Rule | None = None
    limit = 1000
    # A partition is refined by bit masks. Stop enumerating larger maps once
    # even their minimum description length cannot improve on this solution.
    for k in range(1, 4):
        penalty = 1 << k
        if k + penalty >= limit:
            break
        for cols in combinations(distinct, k):
            cost = penalty + sum(size(distinct[c]) for c in cols)
            if cost >= limit:
                continue
            parts = [mask]
            for col in cols:
                parts = [cell for p in parts for cell in (p & ~col, p & col)]
                if not all(parts):
                    break
            if not all(parts) or any(p & ones and p & ~ones for p in parts):
                continue
            best = Rule(tuple(distinct[c] for c in cols), tuple(int(bool(p & ones)) for p in parts))
            limit = cost
    return best
