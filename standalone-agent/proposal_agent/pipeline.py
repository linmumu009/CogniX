"""Turn proposed readings into ordinary phase-one observations, with all real outcomes."""

from __future__ import annotations

import random
from dataclasses import dataclass, replace
from typing import Any

from copy_agent.files import Data, require, stamp
from decision_agent import Planner, Problem, State

from .rules import Rows, demand, integers, vector


@dataclass(frozen=True)
class Layout:
    seed: int
    count: int
    slow: int  # one-based stage needing preparation
    setup: int
    locate: bool = True
    read_price: int = 1
    sensor_price: int = 1

    @property
    def budget(self) -> int:
        return self.setup + self.sensor_price + 2

    def names(self) -> list[str]:
        rng = random.Random(f"actions/{self.seed}")
        return [f"t{n}" for n in rng.sample(range(100, 999), self.count + 3)]


@dataclass(frozen=True)
class Predicate:
    operation: int
    x: int
    y: int

    @classmethod
    def parse(cls, value: Any, width: int) -> Predicate:
        fields = vector(value, 3)
        demand(integers(fields, 1, width) and fields[0] <= 3 and fields[1] != fields[2])
        return cls(*fields)

    def describe(self) -> list[int]:
        return [self.operation, self.x, self.y]

    def evaluate(self, row: list[int]) -> bool:
        a, b = row[self.x - 1], row[self.y - 1]
        if self.operation == 1:
            return a == b
        if self.operation == 2:
            return a < b
        return a % 2 == b % 2


@dataclass(frozen=True)
class Material:
    rows: list[Rows]
    rule: Predicate
    price: int = 1
    trusted: bool = True
    allowed: bool = True

    def results(self) -> list[set[bool]]:
        return [{self.rule.evaluate(r) for r in group} for group in self.rows]


def model(layout: Layout, extra: Material | None = None) -> Problem:
    """Stage identity is never used as an action name. A single bit can be
    nondeterministic. Do not assume a convenient outcome or a lucky repeat.
    """
    names = layout.names()
    stages = [str(n + 1) for n in range(layout.count)]
    goals: list[Data] = [{"id": "book", "evidence": [["bytes", "links"]]}]
    if layout.locate:
        goals.append({"id": "location", "identify": True})
    actions: list[Data] = []
    for cut in range(1, layout.count):
        actions.append(
            {
                "id": names[cut - 1],
                "kind": "observe",
                "permissions": ["read"],
                "cost": layout.read_price,
                "sources": ["record"],
                "requires": ["old"],
                "outcomes": [
                    {"label": "gone", "cases": stages[:cut]},
                    {"label": "present", "cases": stages[cut:]},
                ],
            }
        )
    permissions = ["read", "build"]
    trusted = ["record", "maker", "audit"]
    if extra is not None:
        require(len(extra.rows) == layout.count and all(extra.rows), "缺少可能的观测")
        outcomes = []
        possible = extra.results()
        for bit in (False, True):
            applies = [s for s, values in zip(stages, possible, strict=True) if bit in values]
            if applies:
                outcomes.append({"label": str(int(bit)), "cases": applies})
        actions.append(
            {
                "id": names[-4],
                "kind": "observe",
                "permissions": ["inspect"],
                "cost": extra.price,
                "sources": ["extra"],
                "requires": ["old"],
                "outcomes": outcomes,
            }
        )
        if extra.allowed:
            permissions.append("inspect")
        if extra.trusted:
            trusted.append("extra")
    actions.extend(
        [
            {
                "id": names[-3],
                "kind": "change",
                "permissions": ["build"],
                "sources": ["maker"],
                "cost": layout.setup,
                "unless": ["ready"],
                "outcomes": [{"label": "ok", "add": ["ready"]}],
            },
            {
                "id": names[-2],
                "kind": "change",
                "permissions": ["build"],
                "sources": ["maker"],
                "cost": 1,
                "unless": ["draft"],
                "needs_if": {"ready": [str(layout.slow)]},
                "outcomes": [{"label": "ok", "add": ["draft"], "remove": ["old"]}],
            },
            {
                "id": names[-1],
                "kind": "observe",
                "permissions": ["read"],
                "sources": ["audit"],
                "cost": 1,
                "requires": ["draft"],
                "outcomes": [{"label": "ok", "add": ["bytes", "links"]}],
            },
        ]
    )
    return Problem.read(
        {
            "scope": stamp([layout.seed, names]),
            "cases": stages,
            "budget": layout.budget,
            "permissions": permissions,
            "trusted": trusted,
            "initial": ["old"],
            "goals": goals,
            "actions": actions,
        }
    )


def first(layout: Layout, extra: Material | None = None) -> Data:
    p = model(layout, extra)
    report = Planner(p).decide(p.start, p.budget)
    names = layout.names()
    tags = [f"after-{c}" for c in range(1, layout.count)] + [
        "proposed",
        "prepare",
        "build",
        "verify",
    ]
    choice = report["choice"]
    return {
        "status": report["status"],
        "action": choice,
        "minimum": report["minimum"],
        "slack": report["slack"],
        "tag": tags[names.index(choice)] if choice else None,
    }


def need(layout: Layout) -> Rows:
    p = model(layout)
    a = Planner(p).observation_need(p.start, p.budget, layout.sensor_price)
    require(a["status"] == "analyzed" and a["minimal_blockers"], "没有确定的额外观测需求")
    return [[int(v) for v in group] for group in a["minimal_blockers"]]


def conflict(rows: list[Rows], test: Predicate, blockers: Rows) -> list[int]:
    for group in blockers:
        for bit in (0, 1):
            matched = []
            for s in group:
                i = next(
                    (n for n, row in enumerate(rows[s - 1], 1) if test.evaluate(row) == bool(bit)),
                    None,
                )
                if i is None:
                    break
                matched.extend([s, i])
            else:
                return [bit, *matched]
    return []


def inspect(layout: Layout, rows: list[Rows], blockers: Rows, raw: list[Any]) -> Material:
    pred = Predicate.parse(raw, len(rows[0][0]))
    witness = conflict(rows, pred, blockers)
    demand(not witness, 6, *witness)
    material = Material(rows, pred, layout.sensor_price)
    demand(first(layout, material)["tag"] == "proposed", 6)
    return material


def switches(seed: int) -> list[Data]:
    """The six public single-factor changes. No provider is needed here."""
    a = Layout(seed, 3, 1, 1)
    b = replace(a, slow=3)
    c = replace(a, slow=2)
    sure = Material([[[1, 2]], [[1, 1]], [[3, 2]]], Predicate(1, 1, 2))
    noisy = replace(sure, rows=[[[1, 2], [1, 1]], [[1, 1]], [[3, 2]]])
    return [
        first(a),
        first(b),
        first(c),
        first(c, sure),
        first(c, noisy),
        first(replace(c, locate=False), noisy),
    ]


def complete(layout: Layout, material: Material) -> Data:
    """Walk the chosen policy for every position and every possible record."""
    p = model(layout, material)
    solution = Planner(p).solve()
    names = layout.names()
    traces = []
    for stage, variants in enumerate(material.rows, 1):
        for row in variants:
            state: State = p.start
            paid = 0
            history = []
            while not p.complete(state):
                choice = solution.best(state)
                require(choice is not None, "未找到可完成的后续")
                assert choice is not None
                cost = choice.cost
                require(paid + cost <= p.budget, "后续超出额度")
                paid += cost
                history.append(choice.id)
                i = names.index(choice.id)
                if i < layout.count - 1:
                    label = "gone" if stage <= i + 1 else "present"
                elif choice.id == names[-4]:
                    label = str(int(material.rule.evaluate(row)))
                else:
                    label = "ok"
                state = choice.next_states(state)[label]
                require(str(stage) in state.cases, "排除了真实位置")
            traces.append((paid, history))
    return {
        "paths": len(traces),
        "worst": max(paid for paid, _ in traces),
        "first": sorted({history[0] for _, history in traces}),
    }
