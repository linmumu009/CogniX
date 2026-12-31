"""Investigate one controlled change at a time, then cover still-missing pairs.

Exploratory schedules. They affect neither the booked primary route nor its outcomes.
"""
from __future__ import annotations
from collections import Counter
from itertools import combinations
from statistics import median

from checks.duty.tickets import get
from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from discovery.record import digest
from .order import HERE, ORDER, SEEDS, orders, position, CALIBRATION, parse_json

RESULT = HERE / "neighbors.json"
VARIANTS = ("pair", "single", "mixed", "triple", "random")


def covered(x, arity):
    return set(combinations(enumerate(x), arity))


def universe(domain, n):
    terms = set().union(*(covered(x, n) for x in domain))
    codes = {t: 1 << i for i, t in enumerate(sorted(terms))}
    return {x: sum(codes[t] for t in covered(x, n)) for x in domain}


def rank(order, masks, start, count):
    selected = [start]
    pool = dict.fromkeys(order)
    running = [m[start] for m in masks]
    while pool and len(selected) <= count:

        def gain(x):
            return tuple((m[x] & ~z).bit_count() for m, z in zip(masks, running))

        a = max(pool, key=gain)
        if not any(gain(a)):
            break
        del pool[a]
        selected.append(a)
        running = [z | m[a] for z, m in zip(running, masks)]
    return selected[1:]


def schedules(order, base, maps, limit):
    near = [x for x in order if sum(a != b for a, b in zip(x, base, strict=True)) == 1]
    singles, pairs, triples = maps
    offset = max(v.bit_length() for v in singles.values())
    both = {k: singles[k] | (pairs[k] << offset) for k in singles}
    original = rank(order, [both], base, limit)
    # The same combination count as the originally selected pairs, even when it stops early.
    n = len(original)
    mixed = list(dict.fromkeys([*near, *original]))[:n]
    return {
        "pair": original,
        "single": near[:n],
        "mixed": mixed,
        "triple": rank(order, [both, triples], base, n),
        "random": list(order[:n]),
    }


def sensitivity(k, faults, seeds=SEEDS):
    m = get(k).mandate
    domain = tuple(c.point for c in m.cells)
    maps = [universe(domain, n) for n in (1, 2, 3)]
    base = domain[0]
    faults = set(map(tuple, faults))
    check(faults and base not in faults, "requires a valid control")
    references = orders(k)[2]
    totals = {a: Counter() for a in VARIANTS}
    runs = []
    for seed in range(seeds):
        order = sorted(domain[1:], key=lambda x: digest(["order-pressure", k, seed, x]))
        arms = schedules(order, base, maps, 24)
        check(arms["pair"] == references[seed][1], "original ordering changed")
        runs.append({})
        for name, points in arms.items():
            hit = position(faults, points)
            runs[-1][name] = int(hit > 0)
            totals[name].update(n=1, inputs=len(points), hit=int(hit > 0), early=int(0 < hit <= 8))
            for i, lookup in enumerate(maps, 1):
                reached = 0
                all_cells = 0
                for p in points:
                    reached |= lookup[p]
                for mask in lookup.values():
                    all_cells |= mask
                totals[name]["covered" + str(i)] += (reached & ~lookup[base]).bit_count()
                totals[name]["total" + str(i)] += (all_cells & ~lookup[base]).bit_count()
    return totals, runs


def evaluate():
    data = parse_json(CALIBRATION.read_text("utf8"))["tasks"]
    rows = {}
    hits = {a: [0] * SEEDS for a in VARIANTS}
    count = {a: Counter() for a in VARIANTS}
    for k, values in data.items():
        totals, runs = sensitivity(k, values["parent"]["contradictions"])
        rows[k] = totals
        for name in VARIANTS:
            count[name].update(totals[name])
            for i, r in enumerate(runs):
                hits[name][i] += r[name]
    out = {
        k: {
            "min": min(v),
            "median": median(v),
            "max": max(v),
            "perfect": v.count(len(rows)),
            **count[k],
        }
        for k, v in hits.items()
    }
    check(
        len({out[k]["inputs"] for k in ("pair", "mixed", "random", "triple")}) == 1,
        "unmatched budgets",
    )
    return {"order": text_hash(ORDER), "cases": rows, "totals": out}


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    results = evaluate()
    publish_or_check(RESULT, results, p.parse_args().create)
    for key, x in results["totals"].items():
        print(key, x)
