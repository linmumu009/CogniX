"""Exact strong planning for positive costs. There is no assumption of fair outcomes."""

from __future__ import annotations

from collections import defaultdict, deque
from collections.abc import Iterable
from dataclasses import dataclass
from heapq import heappop, heappush
from itertools import combinations, count
from typing import Any

from .model import Action, Names, Problem, State, integer

Branches = dict[str, State]
Graph = dict[State, dict[str, Branches]]


@dataclass(frozen=True, slots=True)
class Limits:
    states: int = 12_000
    transitions: int = 120_000

    def __post_init__(self) -> None:
        integer(self.states, "states", 1)
        integer(self.transitions, "transitions", 1)


class LimitExceeded(Exception):
    """Unknown, never evidence that a strategy cannot exist."""


def _solve(graph: Graph, finals: set[State], costs: dict[str, int]) -> dict[State, int]:
    """Reverse AND/OR search. The last settled child is the worst outcome.

    Read a group (state, action) as one AND edge, even if labels share a child.
    A parent can be reached by any one complete edge. With strictly positive costs
    its optimal children settle first. A cycle without a forced exit never settles.
    """
    parents: dict[State, list[tuple[State, str]]] = defaultdict(list)
    remaining: dict[tuple[State, str], int] = {}
    queue: list[tuple[int, int, State]] = []
    tie = count()
    for src, options in graph.items():
        if src in finals:
            heappush(queue, (0, next(tie), src))
        for action, branches in options.items():
            edge = src, action
            remaining[edge] = len(branches)
            for target in branches.values():
                parents[target].append(edge)

    settled: dict[State, int] = {}
    while queue:
        value, _, state = heappop(queue)
        if state in settled:
            continue
        settled[state] = value
        for edge in parents[state]:
            remaining[edge] -= 1
            src, action = edge
            if remaining[edge] == 0 and src not in settled:
                heappush(queue, (value + costs[action], next(tie), src))
    return settled


@dataclass(slots=True)
class Solution:
    """Exact values for the enumerated graph. A missing value means no strong policy."""

    problem: Problem
    graph: Graph
    values: dict[State, int]
    transitions: int

    def cost(self, state: State, action: Action) -> int | None:
        branches = self.graph[state][action.id]
        if any(child not in self.values for child in branches.values()):
            return None
        return action.cost + max(self.values[child] for child in branches.values())

    def best(self, state: State) -> Action | None:
        optimum = self.values.get(state)
        if optimum is None or optimum == 0:
            return None
        candidates = [
            action
            for action in self.problem.actions
            if action.id in self.graph[state] and self.cost(state, action) == optimum
        ]
        # An incomparable permission set is not a superset. Keep declaration order.
        minimal = [
            a for a in candidates if not any(b.permissions < a.permissions for b in candidates)
        ]
        if all(a.wait is not None for a in minimal):
            return min(minimal, key=lambda a: a.wait or 0)
        return minimal[0]

    def assessment(self, state: State, action: Action, budget: int) -> dict[str, Any]:
        """Report all visible continuations, including a witness against a bad proposal."""
        row: dict[str, Any] = {"cost": action.cost}
        if action.id not in self.graph[state]:
            row["status"] = "blocked"
            row["because"] = action.blocked(state, self.problem.permissions, self.problem.trusted)
            return row
        branches = self.graph[state][action.id]
        total = self.cost(state, action)
        row["minimum"] = total
        if total is None:
            row["status"] = "no_strategy"
        else:
            row["status"] = "feasible" if total <= budget else "over_budget"
            row["slack"] = budget - total
        outcomes = {}
        for label, child in branches.items():
            needed = self.values.get(child)
            fits = needed is not None and needed <= budget - action.cost
            next_step = self.best(child) if fits else None
            outcomes[label] = {
                **child.describe(),
                "available": budget - action.cost,
                "needed": needed,
                "can_continue": fits,
                "next": next_step.id if next_step else None,
                "met": [g.id for g in self.problem.goals if g.met(child)],
            }
        row["outcomes"] = outcomes
        if row["status"] != "feasible":
            row["witness"] = next(
                label
                for label, child in branches.items()
                if child not in self.values or self.values[child] + action.cost == total
            )
        return row

    def report(self, state: State, budget: int) -> dict[str, Any]:
        minimum = self.values.get(state)
        if minimum == 0:
            status = "deliver"
        elif minimum is None:
            status = "no_strategy"
        elif minimum > budget:
            status = "over_budget"
        else:
            status = "act"
        options = (
            {}
            if status == "deliver"
            else {a.id: self.assessment(state, a, budget) for a in self.problem.actions}
        )
        chosen = self.best(state) if status == "act" else None
        return {
            "status": status,
            "minimum": minimum,
            "slack": None if minimum is None else budget - minimum,
            "choice": chosen.id if chosen else None,
            "feasible": [k for k, row in options.items() if row["status"] == "feasible"],
            "options": options,
            "search": {"states": len(self.graph), "transitions": self.transitions},
        }

    def certificate(self) -> list[dict[str, Any]]:
        """All legal edges, not just the winning path. Checkable without the search."""
        ids = {s: i for i, s in enumerate(self.graph)}
        rows = []
        for state, edges in self.graph.items():
            step = self.best(state)
            rows.append(
                {
                    **state.describe(),
                    "value": self.values.get(state),
                    "optimal": step.id if step else None,
                    "edges": {
                        a: {label: ids[child] for label, child in branch.items()}
                        for a, branch in edges.items()
                    },
                }
            )
        return rows


class Planner:
    def __init__(self, problem: Problem, limits: Limits = Limits()) -> None:
        self.problem = problem
        self.limits = limits

    def solve(self, roots: Iterable[State] | None = None) -> Solution:
        p = self.problem
        graph: Graph = {}
        todo: deque[State] = deque()
        finals: set[State] = set()
        transitions = 0

        def include(state: State) -> None:
            if state not in graph:
                if len(graph) >= self.limits.states:
                    raise LimitExceeded("states")
                graph[state] = {}
                todo.append(state)

        for root in (p.start,) if roots is None else roots:
            if not root.cases <= p.start.cases:
                raise ValueError("state outside problem")
            include(root)
        while todo:
            state = todo.popleft()
            if p.complete(state):
                finals.add(state)
                continue
            for action in p.actions:
                if action.blocked(state, p.permissions, p.trusted):
                    continue
                branches = action.next_states(state)
                transitions += len(branches)
                if transitions > self.limits.transitions:
                    raise LimitExceeded("transitions")
                graph[state][action.id] = branches
                for target in branches.values():
                    include(target)
        values = _solve(graph, finals, {a.id: a.cost for a in p.actions})
        return Solution(p, graph, values, transitions)

    def decide(self, state: State, budget: int, *, proof: bool = False) -> dict[str, Any]:
        integer(budget, "budget")
        try:
            solution = self.solve([state])
        except LimitExceeded as exc:
            return {"status": "unknown", "limit": str(exc), "choice": None, "feasible": None}
        report = solution.report(state, budget)
        if proof:
            report["certificate"] = solution.certificate()
        return report

    def observation_need(self, state: State, budget: int, cost: int) -> dict[str, Any]:
        """Which cases must a hypothetical pure reading separate, at this price?

        Narrowing the case set never invalidates a policy: guards become no stronger,
        visible facts stay fixed, and goals only get easier. Thus testing minimal
        failing subsets suffices. Bound this optional, exponential analysis explicitly.
        """
        integer(budget, "budget")
        integer(cost, "observation cost", 1)
        if cost > budget:
            return {"status": "unaffordable", "cost": cost}
        if len(state.cases) > 10:
            return {"status": "unknown", "limit": "observation_cases"}
        cases = sorted(state.cases)
        subsets = [
            frozenset(group)
            for size in range(1, len(cases) + 1)
            for group in combinations(cases, size)
        ]
        try:
            solution = self.solve(State(group, state.facts) for group in subsets)
        except LimitExceeded as exc:
            return {"status": "unknown", "limit": str(exc)}
        left = budget - cost
        blockers: list[Names] = []
        for group in subsets:
            if any(b <= group for b in blockers):
                continue
            needed = solution.values.get(State(group, state.facts))
            if needed is None or needed > left:
                blockers.append(group)
        # A deterministic two-label partition works iff no failing subset is
        # monochromatic. Mirror partitions are equivalent.
        partition = next(
            (
                [sorted(group), sorted(state.cases - group)]
                for group in subsets
                if cases[0] in group
                and group != state.cases
                and all(b & group and b - group for b in blockers)
            ),
            None,
        )
        return {
            "status": "analyzed",
            "cost": cost,
            "remaining": left,
            "minimal_blockers": [sorted(b) for b in blockers],
            "binary_example": partition,
        }
