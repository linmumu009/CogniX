"""Finite diagnostics. Enumerate action trees independently of the memoized planner."""
from __future__ import annotations

from argparse import ArgumentParser
from collections import Counter
from itertools import combinations, product
from discovery.record import encode
from deliberation.choice import Planner, Offer
from deliberation.loop import Forecast, investigate, observed, Task
from checks.engineering.ledger import check
from checks.tenth_review.account import publish
from .audit import HERE

PATH = HERE / "mechanism.json"
W = (4, 3, 2, 1)


def trees(table, active, unused, credit, charges):
    # Yield the set of worlds selected correctly and total weighted expense.
    yield (min(active),), 0
    for j in unused:
        if charges[j] > credit:
            continue
        branches = [{k for k in active if table[k][j] == y} for y in (0, 1)]
        if any(not g for g in branches):
            continue
        plans = [trees(table, g, unused - {j}, credit - charges[j], charges) for g in branches]
        for l, r in product(*plans):
            yield l[0] + r[0], l[1] + r[1] + charges[j] * sum(W[i] for i in active)


def measure(table, policy, budget, price):
    questions = [Offer({"x": i}, c) for i, c in enumerate(price)]
    agent = Planner(questions, table, W, [])
    hits = []
    expense = 0
    trace = []
    for world in range(4):
        live = tuple(range(4))
        order = []
        left = budget
        while True:
            plan = agent.select(live, order, left, policy)
            j = plan["index"]
            if j is None:
                break
            if (
                policy == "greedy"
                and not next(o for o in plan["options"] if o["index"] == j)["pairs"]
            ):
                break  # give the greedy comparison the same opportunity to stop
            check(j not in order and price[j] <= left, "invalid selection")
            order.append(j)
            live = tuple(i for i in live if table[i][j] == table[world][j])
            left -= price[j]
        if world == live[0]:
            hits.append(world)
        trace.append(order)
        expense += W[world] * (budget - left)
    return dict(
        hits=hits,
        weighted=sum(W[i] for i in hits),
        reverse=sum(W[3 - i] for i in hits),
        spend=expense,
        trace=trace,
    )


def enumerate_trees():
    partitions = [(0,) + v for v in product((0, 1), repeat=3) if any(v)]
    stats = Counter()
    examples = {}
    for patterns in combinations(partitions, 3):
        table = tuple(zip(*patterns))
        for price in product((1, 2), repeat=3):
            for budget in range(1, 4):
                truth = max(
                    (sum(W[i] for i in hits), -spend)
                    for hits, spend in trees(table, set(range(4)), set(range(3)), budget, price)
                )
                a = measure(table, "dispute", budget, price)
                b = measure(table, "greedy", budget, price)
                check(
                    (a["weighted"], -a["spend"]) == truth,
                    "planner is not maximizing recoverable weight",
                )
                more = a["weighted"] > b["weighted"]
                less = a["weighted"] == b["weighted"] and a["spend"] < b["spend"]
                uniform = len(a["hits"]) < len(b["hits"])
                reverse = a["reverse"] < b["reverse"]
                stats.update(
                    tables=1, more=more, less=less, uniform_loss=uniform, reverse_loss=reverse
                )
                for flag, key in (
                    (more, "more"),
                    (less, "less"),
                    (uniform, "uniform_loss"),
                    (reverse, "reverse_loss"),
                ):
                    if flag and key not in examples:
                        examples[key] = dict(
                            table=table, price=price, budget=budget, decision=a, greedy=b
                        )
    return dict(counts=dict(stats), examples=examples)


def corruption():
    known = tuple(dict(input=v, output=v) for v in (1, 2, 3))
    task = Task("copy the reference", known, (Offer(4),), "v1")
    public = tuple(observed(v) for v in (1, 2, 3))
    slate = [Forecast(str(i), public, (observed(i),)) for i in (4, 5)]
    results = {}
    for k, response in {
        "clean": [4, 1, 4],
        "transient": [5, 1, 4],
        "failed_control": [5, 0, 5],
        "persistent": [5, 1, 5],
    }.items():
        seq = iter(response)
        d = investigate(
            task,
            slate,
            "decision",
            1,
            lambda x: ("v1", next(seq)),
            lambda sig, pts: [observed(1), observed(int(sig))],
        )
        results[k] = dict(choice=d["chosen"], held=d["held"], reason=d["reason"])
    check(
        results["clean"]["choice"] == "4"
        and results["transient"]["held"]
        and results["failed_control"]["held"]
        and results["persistent"]["choice"] == "5",
        "changed fault model",
    )
    return results


def analyze():
    return dict(trees=enumerate_trees(), corruption=corruption())


if __name__ == "__main__":
    p = ArgumentParser()
    p.add_argument("--create", action="store_true")
    result = analyze()
    publish(PATH, result, p.parse_args().create)
    print(encode(result))
