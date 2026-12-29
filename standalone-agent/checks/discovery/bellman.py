"""Small independent exhaustive check of the planner, including the cost of stopping."""

from __future__ import annotations

from fractions import Fraction
from itertools import product
from random import Random
from typing import Callable

from concepts.task import Task
from discovery.campaign import Inspection
from discovery.doubt import Audit, Order
from discovery.features import Rule
from discovery.record import Data, digest
from ..concepts.oracle import require
from .suspicion import stable
from .worlds import task


def price(t: Task, truth: tuple[int, ...], use: bool) -> int:
    paid: dict[int, int] = {}
    k = t.threshold
    while True:
        positions = [j for j in range(len(truth)) if j not in paid]
        if (
            not positions
            or k
            and (sum(paid.values()) >= k or sum(paid.values()) + len(positions) < k)
        ):
            return sum(t.costs[j] for j in paid)
        target = int(bool(k and k * 2 <= len(truth) + 1))

        def rank(i: int) -> tuple[bool, int, int]:
            return use and k is not None and stable(t.words[i]) != target, t.costs[i], i

        j = min(positions, key=rank)
        paid[j] = truth[j]
        use = use and stable(t.words[j]) == truth[j]


def tariffs() -> int:
    rng = Random(1881)
    count = 0
    rule = Rule((1, -1), (0, 1, 1, 0))
    for n in range(1, 6):
        for forecast in product((0, 1), repeat=n):
            for k in range(n + 1):
                card = task(rng, "tariff", n=3, count=n, k=k or 1)
                if not k:
                    del card["goal"]
                for i, x in enumerate(card["items"]):
                    x["x"] = "00" + str(forecast[i])
                    x["cost"] = 1 + i % 2
                card["budget"] = 2 * n
                t = Task.read(card)
                order = Order.build(t, rule)
                for truth in product((0, 1), repeat=n):
                    for use in (True, False):
                        worker = Inspection(t, rule, use)
                        while (j := worker.next()) is not None:
                            worker.add(truth[j])
                        p = price(t, truth, use)
                        require(
                            worker.spent == order.price(t, truth, use) == p,
                            "wrong cost of actual order",
                        )
                        count += 1
    return count


def possibilities(words: tuple[str, ...]) -> list[dict[str, int]]:
    # No imports of the planner's representation, table, or enumerator.
    flags: list[Callable[[str], bool]] = [lambda x: False, lambda x: True]
    for a, b in product("01", repeat=2):

        def ends(x: str, a: str = a, b: str = b) -> bool:
            return x[0] == a and x[-1] == b

        flags.append(ends)
    for i in (0, -1, 1, -2, 2, -3):
        for v in "01":

            def match(x: str, i: int = i, v: str = v) -> bool:
                return x[i] == v

            flags.append(match)
    worlds = []
    for flag in flags:
        labels = {x: stable(x) ^ int(flag(x)) for x in words}
        if labels not in worlds:
            worlds.append(labels)
    return worlds


def exhaustive(seed: int, count: int = 12) -> Data:
    rng = Random(seed)
    charges = tariffs()
    cases = []
    forks = 0
    for trial in range(count):
        now = Task.read(task(rng, "loss", n=6, count=5, k=2))
        jobs = [Task.read(task(rng, "loss", n=7, count=5, k=k, factor=10)) for k in (1, 2, 4, 5)]
        actions = tuple(range(5))
        h = Fraction(1 + rng.randrange(4), 6)
        worlds = possibilities(tuple(x for t in (now, *jobs) for x in t.words))
        prior = [1 - h] + [h / (len(worlds) - 1)] * (len(worlds) - 1)
        planner = Audit(
            Rule((1, -1), (0, 1, 1, 0)), now, jobs, actions, (h.numerator, h.denominator)
        )
        charges_by_world = [
            [[price(t, tuple(w[x] for x in t.words), p) for p in (False, True)] for t in jobs]
            for w in worlds
        ]
        # Enumerate all simultaneous assignments. At a contradiction use only neutral orders.
        menus = list(product((0, 1), repeat=len(jobs)))
        costs = [[sum(s[j][v] for j, v in enumerate(m)) for s in charges_by_world] for m in menus]

        def search(paid: dict[int, int], budget: int) -> Fraction:
            nonlocal forks
            active = [
                i
                for i, w in enumerate(worlds)
                if all(w[now.words[j]] == y for j, y in paid.items())
            ]
            total = sum((prior[i] for i in active), Fraction(0))
            offers = costs if 0 in active else costs[:1]
            direct = min(sum((prior[i] * row[i] for i in active), Fraction(0)) for row in offers)
            best = direct
            pick = None
            if 0 in active:
                for j in actions:
                    if (
                        j in paid
                        or now.costs[j] > budget
                        or len({worlds[i][now.words[j]] for i in active}) < 2
                    ):
                        continue
                    children = [search({**paid, j: v}, budget - now.costs[j]) for v in (0, 1)]
                    candidate = now.costs[j] * total + children[0] + children[1]
                    if candidate < best:
                        best, pick = candidate, j
            live = planner.filter(paid)
            cost, index = planner.solve(live, budget)
            require(
                Fraction(cost, planner.mass(planner.full)) == best and pick == index,
                "suboptimal experiment",
            )
            check = planner.plan(paid, budget)
            if 0 in active:
                require(
                    Fraction(*check["net_value"]) == (direct - best) / total,
                    "bad value of information",
                )
                require(
                    check["status"] == ("stop" if pick is None else "ask"), "wrong stopping rule"
                )
            else:
                require(check["status"] == "withdrawn", "early counterexample ignored")
            forks += 1
            return best

        for left in range(7):
            expected = search({}, left)
            cases.append([trial, left, str(expected), planner.plan({}, left)["status"]])
    return {
        "tariffs": charges,
        "states": forks,
        "problems": len(cases),
        "asks": sum(c[-1] == "ask" for c in cases),
        "digest": digest(cases),
    }
