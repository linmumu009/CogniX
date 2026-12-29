"""Exhaustive expected costs under a changed set of possible prediction errors."""

from fractions import Fraction
from itertools import product
from random import Random
from concepts.task import Task
from discovery.features import Rule
from discovery.record import Data, digest
from reflection.errors import Concern, LearnedAudit
from ..concepts.oracle import require
from ..discovery.bellman import possibilities, price
from ..discovery.suspicion import stable
from ..discovery.worlds import task


def evaluate() -> Data:
    rng = Random(258)
    nodes = 0
    cases = []
    old = Rule((1, -1), (0, 1, 1, 0))
    for k in range(16):
        current = Task.read(task(rng, "sample", n=9, count=5, k=1))
        jobs = [Task.read(task(rng, "sample", n=10, count=5, k=j, factor=12)) for j in (1, 3, 5)]
        words = tuple(x for t in (current, *jobs) for x in t.words)
        worlds = possibilities(words)
        additions = []
        for code in (6, 8, 14, 9)[: 1 + k % 4]:
            e = Rule((4, -4), tuple((code >> i) & 1 for i in range(4)))
            additions.append(Concern("sample", old, e, str(code), 24, 8, 10))
            more = {x: stable(x) ^ ((code >> int(x[3] + x[-4], 2)) & 1) for x in words}
            if more not in worlds:
                worlds.append(more)
        # Repeated evidence for the same scenario cannot add probability mass.
        menu = tuple(range(5))
        h = Fraction(k % 4 + 1, 6)
        audit = LearnedAudit(
            old,
            current,
            jobs,
            menu,
            (h.numerator, h.denominator),
            tuple([*additions, additions[0]]),
        )
        probs = [1 - h] + [h / (len(worlds) - 1)] * (len(worlds) - 1)
        charges = [
            [[price(t, tuple(w[x] for x in t.words), flag) for flag in (False, True)] for t in jobs]
            for w in worlds
        ]
        plans = [
            [sum(c[j][v] for j, v in enumerate(order)) for c in charges]
            for order in product((0, 1), repeat=len(jobs))
        ]

        def solve(paid: dict[int, int], left: int) -> Fraction:
            nonlocal nodes
            live = [
                i
                for i, w in enumerate(worlds)
                if all(w[current.words[j]] == v for j, v in paid.items())
            ]
            mass = sum((probs[i] for i in live), Fraction())
            costs = plans if 0 in live else plans[:1]
            stop = min(sum((probs[i] * p[i] for i in live), Fraction()) for p in costs)
            best, pick = stop, None
            if 0 in live:
                for j in menu:
                    cost = current.costs[j]
                    if cost > left or len({worlds[i][current.words[j]] for i in live}) < 2:
                        continue
                    estimate = mass * cost + sum(
                        (solve({**paid, j: y}, left - cost) for y in (0, 1)), Fraction()
                    )
                    if estimate < best:
                        pick, best = j, estimate
            shown = audit.plan(paid, left)
            require(shown["survivors"] == len(live), "wrong evidence conditioning")
            if 0 not in live:
                require(shown["status"] == "withdrawn", "contradicted rule survived")
            else:
                require(
                    Fraction(*shown["stopping_cost"]) == stop / mass
                    and Fraction(*shown["optimal_cost"]) == best / mass,
                    "wrong expected cost",
                )
                require(
                    shown.get("item") == (current.ids[pick] if pick is not None else None),
                    "wrong first experiment",
                )
                require(Fraction(*shown["net_value"]) == (stop - best) / mass, "wrong gain")
            nodes += 1
            return best

        for budget in range(7):
            cases.append([k, budget, str(solve({}, budget)), audit.plan({}, budget)["status"]])
    return {
        "states": nodes,
        "problems": len(cases),
        "ask": sum(row[3] == "ask" for row in cases),
        "digest": digest(cases),
    }
