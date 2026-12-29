"""A bounded, offline proposer for small window expressions. No outcome oracle."""

from __future__ import annotations

from functools import lru_cache
from itertools import combinations, product
from typing import Any

from .features import BINARY, FOLDS, Data, Expr, export, fit, load_expr, size
from .operate import Proposer


@lru_cache(maxsize=1)
def expressions() -> tuple[Expr, ...]:
    # A moving binary relation over two different references in the first
    # three offsets from either end, with optional literal negations.
    positions = [f"{side}{n}" for side in "ij" for n in range(1, 4)]
    pool = set()
    for x, y in combinations(positions, 2):
        for fold, binary, s, t in product(FOLDS, BINARY, (0, 1), (0, 1)):
            a = ["not", x] if s else x
            b = ["not", y] if t else y
            pool.add(load_expr([fold, [binary, a, b]]))
    return tuple(sorted(pool, key=lambda e: (size(e), repr(e))))


class Search:
    """Return the simplest viable two-reference scan, optionally with one fixed input."""

    def __init__(self) -> None:
        self.tried = 0
        self.offered: list[bool] = []

    def ask(self, task: str, ticket: str, rows: list[list[Any]]) -> Data:
        samples = {x: y for x, y in rows}
        n = min(map(len, samples))
        positions = (*range(1, n + 1), *range(-1, -n - 1, -1))
        best = 1000
        choice = None
        for e in expressions():
            if size(e) + 2 >= best:
                break
            self.tried += 1
            if fit(samples, (e,)):
                best, choice = size(e) + 2, e
            elif size(e) + 5 < best and any(fit(samples, (e, p)) for p in positions):
                best, choice = size(e) + 5, e
        self.offered.append(choice is not None)
        return {"proposals": [] if choice is None else [export(choice)]}


class Router:
    """Choose at the first request per task. A local success never gives the network a grant."""

    def __init__(self, provider: Proposer):
        self.search = Search()
        self.provider = provider
        self.remote: dict[str, bool] = {}
        self.local_calls = 0
        self.model_calls = 0

    def ask(self, task: str, ticket: str, rows: list[list[Any]]) -> Data:
        if task not in self.remote:
            answer = self.search.ask(task, ticket, rows)
            self.remote[task] = not answer["proposals"]
            if not self.remote[task]:
                self.local_calls += 1
                return answer
        if self.remote[task]:
            self.model_calls += 1
            return self.provider.ask(task, ticket, rows)
        self.local_calls += 1
        return self.search.ask(task, ticket, rows)
