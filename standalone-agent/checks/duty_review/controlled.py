"""Recompute residual pair coverage after controlled perturbations. Exploratory, not the frozen arm."""
from __future__ import annotations

from collections import Counter
from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from discovery.record import digest
from .neighbors import universe
from .order import HERE, ORDER, SEEDS, CALIBRATION, parse_json, get, orders, position

FILE = HERE / "controlled.json"
# Provisional weight sweep during design. The last variant fixes the single-input prefix.
WEIGHTS = (0, 0.5, 1.5, 2.5, 4.5, 20)
VALIDATION = 128


def pair_masks(domain):
    a = universe(domain, 1)
    b = universe(domain, 2)
    offset = max(v.bit_length() for v in a.values())
    return {k: a[k] | (b[k] << offset) for k in a}


def prioritize(order, base, masks, count, weight):
    """An input can add new pairs and/or isolate a single-factor contrast with the control."""
    pool = {
        p: weight if sum(x != y for x, y in zip(p, base, strict=True)) == 1 else 0 for p in order
    }
    chosen = []
    cover = masks[base]
    while pool and len(chosen) < count:
        p = max(pool, key=lambda x: (masks[x] & ~cover).bit_count() + pool[x])
        if weight == 0 and not masks[p] & ~cover:
            break
        chosen.append(p)
        del pool[p]
        cover |= masks[p]
    return chosen


def pressure(k, contradictions, variation):
    domain = tuple(c.point for c in get(k).mandate.cells)
    masks = pair_masks(domain)
    pair = universe(domain, 2)
    faults = set(map(tuple, contradictions))
    positive = sorted(set(domain) - faults)
    check(positive and faults and faults <= set(domain), "lacks contrasting observations")
    result = {str(w): Counter() for w in ((0, 20) if variation else WEIGHTS)}
    # Alternative controls use only successful cells and measure sensitivity, not online selection.
    for seed in range(VALIDATION if variation else SEEDS):
        if variation:
            ctrl = positive[int(digest(["different-control", k, seed]), 16) % len(positive)]
        else:
            ctrl = domain[0]
        salt = "other-order" if variation else "order-pressure"
        order = sorted((x for x in domain if x != ctrl), key=lambda x: digest([salt, k, seed, x]))
        original = prioritize(order, ctrl, masks, 24, 0)
        if not variation:
            check(original == orders(k)[2][seed][1], "different pair schedule")
        for code, counts in result.items():
            # If all possible pairs are already covered, a positive-weight alternative
            # spends the remainder in the same tie order so the opportunity counts match.
            chosen = prioritize(order, ctrl, masks, len(original), float(code))
            check(len(chosen) == len(original), "different planned lengths")
            hit = position(faults, chosen)
            probes = min(len(chosen), 4 * ((hit + 3) // 4)) if hit else len(chosen)
            bits = pair[ctrl]
            for p in chosen:
                bits |= pair[p]
            counts.update(
                n=1,
                hit=int(hit > 0),
                prefix8=int(0 < hit <= 8),
                planned=len(chosen),
                until_stop=probes,
                covered=(bits & ~pair[ctrl]).bit_count(),
            )
    return result


def evaluate():
    panels = {}
    for variation, label in [(False, "original"), (True, "other_control")]:
        cases = {}
        total = {}
        for k, item in parse_json(CALIBRATION.read_text("utf8"))["tasks"].items():
            data = pressure(k, item["parent"]["contradictions"], variation)
            cases[k] = data
            for name, c in data.items():
                total.setdefault(name, Counter()).update(c)
        panels[label] = {"cases": cases, "totals": total}
    return {"source": text_hash(ORDER), **panels}


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    data = evaluate()
    publish_or_check(FILE, data, p.parse_args().create)
    print(data["original"]["totals"], data["other_control"]["totals"])
