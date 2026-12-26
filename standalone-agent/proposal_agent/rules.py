"""Small proposal language. No input can name an executable, path, permission or goal."""

from __future__ import annotations

from dataclasses import dataclass
from itertools import permutations
from typing import Any

from copy_agent.files import Data

Rows = list[list[int]]


class Rejected(Exception):
    """A machine-checkable objection suitable for the next proposal round."""

    def __init__(self, code: int, *detail: int):
        self.reason = [code, *detail]
        super().__init__(str(self.reason))


def demand(condition: object, code: int = 1, *detail: int) -> None:
    if not condition:
        raise Rejected(code, *detail)


def vector(raw: Any, size: int) -> list[Any]:
    if type(raw) is not list or len(raw) != size:
        raise Rejected(1)
    return raw


def integers(values: list[Any], low: int, high: int) -> bool:
    return all(type(x) is int and low <= x <= high for x in values)


@dataclass(frozen=True)
class Rule:
    groups: tuple[int, ...]
    order: tuple[int, ...]

    def describe(self) -> Rows:
        return [list(self.groups), list(self.order)]

    @classmethod
    def parse(cls, value: Any, card: Data, *, old: bool) -> Rule:
        groups, order = vector(value, 2)
        size = len(card["rows"][0])
        demand(type(groups) is list and type(order) is list)
        demand(integers(groups, 1, size) and integers(order, -size, size))
        used = groups + [abs(k) for k in order]
        demand(0 not in used and len(set(used)) == len(used))
        if old:
            demand([len(groups), len(order)] == card["shape"] and all(k > 0 for k in order))
        return cls(tuple(groups), tuple(order))

    def predict(self, rows: Rows) -> list[int]:
        """Stable lexicographic sort, then number within each partition."""

        def key(i: int) -> list[int]:
            return [rows[i][abs(col) - 1] * (1 if col > 0 else -1) for col in self.order]

        counters: dict[tuple[int, ...], int] = {}
        result = [0] * len(rows)
        for i in sorted(range(len(rows)), key=key):
            group = tuple(rows[i][j - 1] for j in self.groups)
            counters[group] = counters.get(group, 0) + 1
            result[i] = counters[group]
        return result


def relationships(card: Data) -> Rows:
    """Visible covariation, without a hidden column name or a rule assignment."""
    columns = list(zip(*card["rows"], strict=True))
    return [
        [i + 1, j + 1]
        for i, col in enumerate(columns)
        for j in range(i + 1, len(columns))
        if col == columns[j]
    ]


def exclusions(card: Data) -> Rows:
    """Refute the smallest offending premise. A hole in a group's range cannot
    be fixed by changing the order *inside* it. A reversed prefix cannot be
    fixed by choosing different secondary keys.
    """
    rows = card["rows"]
    seen = card["seen"]
    bad = []
    for col in range(len(rows[0])):
        if card["shape"][0] == 1:
            groups: dict[int, list[int]] = {}
            for row, n in zip(rows, seen, strict=True):
                groups.setdefault(row[col], []).append(n)
            for value, numbers in groups.items():
                if sorted(numbers) != list(range(1, len(numbers) + 1)):
                    bad.append([1, col + 1, value, *sorted(numbers)])
                    break
        elif card["shape"][0] == 0:
            order = sorted(range(len(rows)), key=lambda i: seen[i])
            for i, j in zip(order, order[1:]):
                if rows[i][col] > rows[j][col]:
                    bad.append([2, col + 1, i + 1, j + 1])
                    break
    return bad


def consistent(card: Data) -> list[Rule]:
    """Enumerate hypotheses consistent with public observations only."""
    n = len(card["rows"][0])
    groups, orders = card["shape"]
    hypotheses = []
    for keys in permutations(range(1, n + 1), groups + orders):
        rule = Rule(keys[:groups], keys[groups:])
        if rule.predict(card["rows"]) == card["seen"]:
            hypotheses.append(rule)
    return hypotheses


def preserves(old: Rule, new: Rule, edit: list[int]) -> bool:
    """Only the requested clause may change. A guess never becomes a permission."""
    kind, value = edit
    if kind == 1:
        return new.order == old.order and not new.groups
    if kind == 2:
        return new.groups == old.groups and new.order == (value,)
    if kind == 3:
        return bool(
            old.order
            and new.groups == old.groups
            and new.order[:-1] == old.order[:-1]
            and len(new.order) == len(old.order)
            and new.order[-1] == -old.order[-1]
        )
    return kind == 4 and new.groups == (value,) and new.order == old.order


def contradiction(predicted: list[int], observed: list[int]) -> list[int]:
    return next(
        ([i, p, r] for i, (p, r) in enumerate(zip(predicted, observed, strict=True), 1) if p != r),
        [0, 0, 0],
    )


@dataclass(frozen=True)
class Experiment:
    first: Rule
    other: Rule
    probe: Rows
    tentative: Rule
    forecasts: Rows

    def describe(self) -> Data:
        return {
            "first": self.first.describe(),
            "other": self.other.describe(),
            "probe": self.probe,
            "forecasts": self.forecasts,
        }


def examine(card: Data, reply: Any) -> Experiment:
    """Accept only a useful, authorized experiment. Do not adopt the repair yet."""
    left, right, probe, tentative = vector(reply, 4)
    a, b = (Rule.parse(v, card, old=True) for v in (left, right))
    candidate = Rule.parse(tentative, card, old=False)
    width = len(card["rows"][0])
    demand(type(probe) is list and 2 <= len(probe) <= 5)
    for row in probe:
        demand(integers(vector(row, width), 0, 9))
    for index, rule in enumerate((a, b), 1):
        witness = contradiction(rule.predict(card["rows"]), card["seen"])
        demand(witness[0] == 0, 2, index, *witness)
    demand(a != b, 2)
    demand(preserves(a, candidate, card["edit"]), 4)
    forecasts = [a.predict(probe), b.predict(probe)]
    # There is only one paid experiment. It must resolve every still-feasible
    # explanation, including ones not mentioned by the proposer.
    worlds = consistent(card)
    demand(
        forecasts[0] != forecasts[1]
        and len({tuple(h.predict(probe)) for h in worlds}) == len(worlds),
        3,
    )
    return Experiment(a, b, probe, candidate, forecasts)


def revise(card: Data, exp: Experiment, actual: list[int], reply: Any) -> tuple[Rule, Rule]:
    witness, old, new = vector(reply, 3)
    demand(integers(vector(witness, 3), 0, 99))
    belief = Rule.parse(old, card, old=True)
    patch = Rule.parse(new, card, old=False)
    demand(witness == contradiction(exp.forecasts[0], actual), 5)
    survivors = [h for h in consistent(card) if h.predict(exp.probe) == actual]
    demand(survivors == [belief], 5)
    demand(preserves(belief, patch, card["edit"]), 4)
    return belief, patch
