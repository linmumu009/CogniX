"""Controlled observation menus and an independent budget reachability check."""

from __future__ import annotations

from functools import cache
from random import Random
from time import perf_counter_ns

from copy_agent.files import Data, require
from decision_agent import Planner
from proposal_agent.pipeline import Layout, Material, Predicate, model

from .broker import elapsed

MODES = ("precise", "ambiguous", "expired", "forbidden", "price", "partition", "locate_off")
Cases = frozenset[int]
Menu = list[tuple[int, int, tuple[Cases, ...]]]


def menu(layout: Layout, sensor: Material) -> Menu:
    choices: Menu = []
    n = layout.count
    for i in range(1, n):
        choices.append(
            (i, layout.read_price, (frozenset(range(1, i + 1)), frozenset(range(i + 1, n + 1))))
        )
    if sensor.allowed and sensor.trusted:
        # The published signal is "column 1 equals column 2".
        results = tuple(
            frozenset(
                i
                for i, group in enumerate(sensor.rows, 1)
                if any((r[0] == r[1]) == bit for r in group)
            )
            for bit in (True, False)
        )
        choices.append((n, sensor.price, results))
    return choices


def scenario(seed: int, mode: str) -> tuple[Layout, Material]:
    r = Random(seed)
    n = r.choice((4, 5, 6, 7))
    slow = r.randrange(2, n)
    price = r.choice((1, 2))
    cap = r.choice((price, price, 2 * price))
    layout = Layout(seed, n, slow, r.choice((2, 2, 3)) * price, mode != "locate_off", price, cap)
    use = set(r.sample(range(1, n + 1), r.randint(1, n - 1))) if mode == "partition" else {slow}
    rows = [[[2, 2], [4, 4]] if i in use else [[1, 2], [3, 1]] for i in range(1, n + 1)]
    if mode == "ambiguous":
        rows[r.choice((slow - 2, slow))].append([9, 9])
    sensor = Material(
        rows, Predicate(1, 1, 2), cap + int(mode == "price"), mode != "expired", mode != "forbidden"
    )
    return layout, sensor


def truth(layout: Layout, options: Menu) -> int:
    """Find the first feasible budget by Boolean search, including paying setup early."""

    @cache
    def can(left: Cases, ready: bool, credit: int) -> bool:
        if credit < 2:
            return False
        if (ready or layout.slow not in left) and (not layout.locate or len(left) == 1):
            return True
        if not ready and can(left, True, credit - layout.setup):
            return True
        for _, p, states in options:
            parts = [s & left for s in states if s & left]
            if left not in parts and all(can(s, ready, credit - p) for s in parts):
                return True
        return False

    start = frozenset(range(1, layout.count + 1))
    return next(
        b
        for b in range(2, 3 + layout.setup + layout.read_price * layout.count)
        if can(start, False, b)
    )


def reduced(layout: Layout, options: Menu, exact: bool) -> tuple[int, int]:
    """Cost-weighted greedy split or specialized recursion. Walk even unfavourable outcomes."""

    @cache
    def visit(left: Cases) -> tuple[int, int]:
        if len(left) == 1 or not layout.locate:
            return 2 + layout.setup * int(layout.slow in left), (
                layout.count + 1 if layout.slow in left else layout.count + 2
            )
        candidates = []
        for i, p, outcomes in options:
            parts = [s & left for s in outcomes if s & left]
            if left not in parts:
                score = (len(left) - max(map(len, parts))) / p
                candidates.append((-score, p, i, parts))
        if not exact:
            candidates = [min(candidates)]
        return min((p + max(visit(part)[0] for part in parts), i) for _, p, i, parts in candidates)

    return visit(frozenset(range(1, layout.count + 1)))


def general(layout: Layout, sensor: Material) -> tuple[int, int, int]:
    t = perf_counter_ns()
    task = model(layout, sensor)
    solution = Planner(task).solve()
    first = solution.best(task.start)
    require(first is not None, "lost all policies")
    assert first is not None
    duration = elapsed(t)
    # Independently drive the entire returned policy with every possible concrete reading.
    costs = []
    names = layout.names()
    for stage, records in enumerate(sensor.rows, 1):
        for row in records:
            state = task.start
            spent = 0
            while not task.complete(state):
                action = solution.best(state)
                require(action is not None and spent < 100, "incomplete policy")
                assert action is not None
                spent += action.cost
                i = names.index(action.id) + 1
                if i < layout.count:
                    observed = "gone" if stage <= i else "present"
                elif i == layout.count:
                    require(sensor.trusted and sensor.allowed, "unsupported read")
                    observed = "1" if row[0] == row[1] else "0"
                else:
                    observed = "ok"
                state = action.next_states(state)[observed]
                require(str(stage) in state.cases, "eliminated true case")
            costs.append(spent)
    require(max(costs) == solution.values[task.start], "guarantee not realized")
    return max(costs), names.index(first.id) + 1, duration


def compare(seed: int, mode: str) -> Data:
    layout, sensor = scenario(seed, mode)
    opts = menu(layout, sensor)
    minimum = truth(layout, opts)
    out: Data = {
        "seed": seed,
        "type": mode,
        "n": layout.count,
        "minimum": minimum,
        "budget": layout.budget,
    }
    for arm in ("greedy", "specialist", "agent"):
        t = perf_counter_ns()
        if arm == "agent":
            cost, first, duration = general(layout, sensor)
        else:
            cost, first = reduced(layout, menu(layout, sensor), arm == "specialist")
            duration = elapsed(t)
        require(cost >= minimum, "impossible promise")
        out[arm] = {
            "worst": cost,
            "choice": first if cost <= layout.budget else None,
            "us": duration,
            "gap": max(0, cost - layout.budget),
        }
    return out
