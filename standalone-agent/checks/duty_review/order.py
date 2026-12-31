"""Reorder tied probes without changing inputs, their outcomes, or stopping rules."""
from __future__ import annotations
from collections import Counter
from dataclasses import replace
from functools import lru_cache
from pathlib import Path
from statistics import median

from adjudication.mandate import facets, next_points
from checks.duty.calibrate import FILE as CALIBRATION
from checks.duty.tickets import get
from checks.engineering.ledger import check, text_hash
from decision_agent.model import parse_json
from discovery.record import digest

HERE = Path(__file__).resolve().parent
ORDER = HERE / "order.json"
SEEDS = 256
BUDGET = (1, 3, 4, 8, 12, 16, 24)


def rank(m, order, verify=False):
    all_terms = sorted(set().union(*(facets(c.point) for c in m.cells)))
    bits = {t: 1 << i for i, t in enumerate(all_terms)}
    masks = {p: sum(bits[t] for t in facets(p)) for p in [m.cells[0].point, *order]}
    pool = dict.fromkeys(order)
    recorded = masks[m.cells[0].point]
    greedy = []
    while pool and len(greedy) < max(BUDGET):
        step = max(pool, key=lambda x: (masks[x] & ~recorded).bit_count())
        if not masks[step] & ~recorded:
            break
        del pool[step]
        recorded |= masks[step]
        greedy.append(step)
    if verify:
        head = m.cells[0]
        by_point = {c.point: c for c in m.cells}
        alternative = replace(m, cells=(head, *(by_point[p] for p in order)))
        check(
            greedy == next_points(alternative, {head.point}, {head.point}, max(BUDGET)),
            "independent order calculation differs",
        )
    return greedy


@lru_cache(None)
def orders(k):
    m = get(k).mandate
    domain = tuple(c.point for c in m.cells[1:])
    natural = rank(m, domain, True)
    result = []
    for seed in range(SEEDS):
        shuffled = sorted(domain, key=lambda p: digest(["order-pressure", k, seed, p]))
        result.append((shuffled[: max(BUDGET)], rank(m, shuffled, seed < 4)))
    return domain, natural, result


def position(faults, chosen):
    return next((i for i, p in enumerate(chosen, 1) if p in faults), 0)


def study(inputs):
    rows = {}
    totals = {mode: {str(n): [0] * SEEDS for n in BUDGET} for mode in ("random", "greedy")}
    for key, (k, contradictions) in inputs.items():
        faults = {tuple(c) for c in contradictions}
        domain, regular, shuffled = orders(k)
        check(faults and faults.issubset(domain), "control failure or missing contrast")
        row = {
            "available": len(domain),
            "violations": len(faults),
            "natural": position(faults, regular),
            "natural_count": len(regular),
        }
        for j, mode in enumerate(totals):
            positions = [position(faults, pair[j]) for pair in shuffled]
            row[mode] = {str(n): sum(0 < p <= n for p in positions) for n in BUDGET}
            row[mode]["first_hit"] = {str(p): c for p, c in Counter(positions).items()}
            for n in BUDGET:
                for s, p in enumerate(positions):
                    totals[mode][str(n)][s] += int(0 < p <= n)
        rows[key] = row
    return {
        "by_case": rows,
        "panels": {
            mode: {
                n: {
                    "min": min(a),
                    "max": max(a),
                    "median": median(a),
                    "total": sum(a),
                    "perfect": a.count(len(inputs)),
                }
                for n, a in by.items()
            }
            for mode, by in totals.items()
        },
    }


def calibration():
    base = parse_json(CALIBRATION.read_text("utf8"))["tasks"]
    matrix = {k: (k, s["parent"]["contradictions"]) for k, s in base.items()}
    return {"calibration": text_hash(CALIBRATION), "orders": SEEDS, **study(matrix)}


if __name__ == "__main__":
    import argparse
    from checks.green_review.compatibility import publish_or_check

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    data = calibration()
    publish_or_check(ORDER, data, p.parse_args().create)
    print(data["panels"])
