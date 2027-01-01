"""Compare disclosure trees without access to the service behind them."""
from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
from functools import lru_cache
from itertools import combinations
from typing import Any

from discovery.record import digest, encode

POLICIES = ("direct", "coverage", "decision", "greedy", "dispute")


@dataclass(frozen=True)
class Offer:
    point: Any
    cost: int = 1

    def __post_init__(self):
        if type(self.cost) is not int or self.cost < 1:
            raise ValueError("queries must have a positive integer cost")


def features(x, path=""):
    """Structure, sizes, signs, punctuation and transitions; no task-specific dictionary."""

    def token(v):
        return (path, str(v))

    yield token(type(x).__name__)
    if isinstance(x, (dict, list, str)):
        yield token("size:" + str(len(x).bit_length()))
    if isinstance(x, dict):
        for k, v in x.items():
            yield from features(v, path + "/" + k)
    elif isinstance(x, list):
        for i, v in enumerate(x):
            yield from features(v, path + ("[0]" if i == 0 else "[]"))
    elif isinstance(x, str):

        def kind(c):
            if c.isdigit():
                return "digit"
            if c.isalpha():
                return "upper" if c.isupper() else "lower"
            return c

        shape = ["<start>", *map(kind, x), "<end>"]
        for a, b in zip(shape, shape[1:]):
            yield token(encode([a, b]))
    elif type(x) in (int, float):
        yield token("sign:" + str((x > 0) - (x < 0)))
        yield token("magnitude:" + str(int(abs(x)).bit_length()))
    else:
        yield token(x)


def distance(a, b):
    return Fraction(len(a ^ b), len(a | b))


class Planner:
    """A leaf chooses one implementation. Compare success mass, then weighted spend.

    Deterministic forecasts, positive weights. A used column is constant in its
    child, so it can never be a useful split there. Memoization needs only the
    surviving rows and credit, not the entire tree of previous choices.
    """

    def __init__(self, offers, predictions, weights, examples):
        self.offers = tuple(offers)
        self.predictions = tuple(tuple(map(encode, row)) for row in predictions)
        self.weights = tuple(weights)
        if (
            len(self.offers) > 64
            or len(set(encode(o.point) for o in self.offers)) != len(self.offers)
            or len(self.weights) != len(self.predictions)
            or len(self.weights) > 12
            or any(type(w) is not int or w <= 0 for w in self.weights)
            or any(len(row) != len(self.offers) for row in self.predictions)
        ):
            raise ValueError("invalid decision table")
        self.shape = [set(features(o.point)) for o in self.offers]
        self.seen = [set(features(x)) for x in examples]

    def select(self, live, asked, left, policy):
        if policy not in POLICIES or type(left) is not int or not 0 <= left <= 12:
            raise ValueError("invalid policy or budget")
        if policy == "direct":
            return dict(index=None, why="direct", options=[])
        seen = self.seen + [self.shape[i] for i in asked]
        prices = [q.cost for q in self.offers]
        free = [i for i, c in enumerate(prices) if c <= left and i not in asked]
        if not free:
            return dict(index=None, why="no_affordable_query", options=[])

        def partition(ids, col):
            groups = {}
            for i in ids:
                groups.setdefault(self.predictions[i][col], []).append(i)
            return [tuple(g) for g in groups.values()]

        def mass(ids):
            return sum(self.weights[i] for i in ids)

        def leaf(ids):
            return max((self.weights[i] for i in ids), default=0)

        def value(ids, credit, col, children):
            sub = [best(g, credit - prices[col]) for g in children]
            return sum(n for n, _ in sub), prices[col] * mass(ids) + sum(c for _, c in sub)

        @lru_cache(None)
        def best(ids, credit):
            score, spend = leaf(ids), 0
            if len(ids) < 2 or not credit:
                return score, spend
            for col in free:
                if prices[col] > credit:
                    continue
                children = partition(ids, col)
                if len(children) < 2:
                    continue
                gain, cost = value(ids, credit, col, children)
                if (gain, -cost) > (score, -spend):
                    score, spend = gain, cost
            return score, spend

        options = []
        keys = []
        for col in free:
            price = prices[col]
            novelty = min((distance(self.shape[col], s) for s in seen), default=Fraction(1))
            coverage = (novelty / price, novelty, -price, digest(self.offers[col].point))
            groups = partition(live, col)
            pairs = sum(mass(a) * mass(b) for a, b in combinations(groups, 2))
            score = (leaf(live), 0)
            if policy in ("decision", "dispute") and len(groups) > 1:
                score = value(live, left, col, groups)
            options.append(
                dict(
                    index=col,
                    price=price,
                    novelty=str(novelty),
                    pairs=pairs,
                    mass=score[0],
                    spend=score[1],
                )
            )
            if policy == "coverage":
                keys.append(coverage)
            elif policy == "greedy":
                keys.append((Fraction(pairs, price), coverage))
            else:
                keys.append((score[0], -score[1], coverage))
        selected = options[max(range(len(keys)), key=keys.__getitem__)]
        informative = bool(selected["pairs"])
        if policy == "dispute" and not informative:
            return dict(index=None, why="agreement", options=options)
        reason = (
            "coverage"
            if policy == "coverage"
            else "challenge"
            if not informative
            else "pair_split"
            if policy == "greedy"
            else "outcome_value"
        )
        return dict(
            index=selected["index"], why=reason, options=options, stop=leaf(live), total=mass(live)
        )
