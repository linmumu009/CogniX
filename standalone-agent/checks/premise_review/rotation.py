"""Repeat only the search order against real outputs. No repairs borrowed across arms."""

from __future__ import annotations

from collections import Counter, defaultdict
from copy import copy

from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.premises import ledger, grading
from decision_agent.model import parse_json
from discovery.record import encode
from premise_agent.review import select_suggestions
from . import evidence
from .history import HERE

ROTATIONS = HERE / "rotation.json"
SEEDS = 32


def intervention(s, suggestions, seed):
    """Freeze the same legal proposals. All tie-breakers use the same seed."""
    local = s.choose("local", 6, seed=seed)
    fixed = s.choose("fixed", 6, seed=seed)

    def mix(head, kind, rank=True):
        if rank:
            rest = select_suggestions(suggestions, head)
        else:
            seen = {encode(p["input"]) for p in head}
            rest = [p for p in suggestions if encode(p["input"]) not in seen][:3]
        chosen = head + rest
        if len(chosen) < 6:
            chosen += s.choose(kind, 6 - len(chosen), chosen, seed)
        return chosen

    def omit(key):
        blind = copy(s)
        blind.candidates = [{**p, key: []} for p in s.candidates]
        return blind.choose("local", 6, seed=seed)

    ordered = suggestions[:6]
    if len(ordered) < 6:
        ordered += s.choose("fixed", 6 - len(ordered), ordered, seed)
    return {
        "fixed": fixed,
        "local": local,
        "joint": mix(local[:3], "local"),
        "model": ordered,
        "raw_tail": mix(local[:3], "local", False),
        "fixed_tail": mix(fixed[:3], "fixed"),
        "no_relation": omit("split"),
        "no_source": omit("lines"),
    }


def moment(chosen, index, errors):
    check(
        len(chosen) == 6 and len({encode(r["input"]) for r in chosen}) == 6,
        "not an equal-budget test",
    )
    return next((n for n, p in enumerate(chosen, 1) if index[encode(p["input"])] in errors), 0)


def trial(row, g):
    key = row["trial"]["key"]
    s, offers = evidence.initial_search(row, evidence.editions(row)["start"])
    idx = {encode(p): i for i, p in enumerate(g["inputs"])}
    obs = g["observations"][g["versions"][key]["start"]]
    check(not obs["unknown"], "instrument failure in ranking audit")
    errs = set(obs["errors"])
    pool = set(g["sources"]["machine"])
    offered = {idx[encode(p["input"])] for p in offers}
    times = defaultdict(list)
    for seed in range(SEEDS):
        choices = intervention(s, offers, seed)
        for k, v in choices.items():
            first = moment(v, idx, errs)
            times[k].append(first)
            if not seed and k in row["review"]:
                r = row["review"][k]
                check(
                    encode(r["selected"]) == encode(v[: len(r["selected"])]),
                    "incorrect prefix " + key,
                )
                check((r["index"] + 1 if r["proof"] else 0) == first, "wrong original finding")
    return {
        "times": times,
        "pool": len(pool),
        "mechanical_fail": len(pool & errs),
        "offers": len(offered),
        "offered_fail": len(offered & errs),
        "extra": len(offered - pool),
        "extra_fail": len((offered - pool) & errs),
    }


def cover(patterns):
    """Small exact DP over program failures. Each candidate can be selected once."""
    dp = {frozenset(): ()}
    seen = set()
    for i, bits in enumerate(patterns):
        s = frozenset(bits)
        if not s or s in seen:
            continue
        seen.add(s)
        for prev, indices in list(dp.items()):
            union = prev | s
            points = indices + (i,)
            if union not in dp or (len(points), points) < (len(dp[union]), dp[union]):
                dp[union] = points
    all_bad = frozenset().union(*dp)
    return {"covered": len(all_bad), "tests": list(dp[all_bad])}


def frontier(g):
    """Do not treat a public-red edit as an eligible shipment."""
    out = {}
    cases = sorted(g["observations"].items())
    for name, universe in [
        ("mechanical", g["sources"]["machine"]),
        ("combined", range(len(g["inputs"]))),
    ]:
        points = list(universe)
        answers = cover([[rid for rid, item in cases if i in item["errors"]] for i in points])
        out[name] = {
            "distinguishable": answers["covered"],
            "hindsight": [points[i] for i in answers["tests"]],
        }
    return out


def summary(rows, matrix, scores, analysis):
    result = {}
    for group in ("all", "controlled", "live"):
        keys = [
            i
            for i, r in rows.items()
            if group == "all" or ((r["trial"]["origin"] == "live") == (group == "live"))
        ]
        if not keys:
            continue
        counts = {}
        for policy in analysis[keys[0]]["times"]:
            by = {}
            for n in (1, 3, 6):

                def rate(seed, keys):
                    return sum(0 < analysis[k]["times"][policy][seed] <= n for k in keys)

                hits = [rate(seed, keys) for seed in range(SEEDS)]
                bad = [i for i in keys if scores[i]["versions"]["start"]["failures"]]
                correct = [rate(seed, bad) for seed in range(SEEDS)]
                by[str(n)] = {
                    "range": [min(hits), max(hits)],
                    "sum": sum(hits),
                    "seed0": hits[0],
                    "on_hidden_defects": sum(correct),
                }
            counts[policy] = by
        combined = Counter()
        for k in keys:
            a = analysis[k]
            combined.update(
                offers=a["offers"],
                extra=a["extra"],
                extra_fail=a["extra_fail"],
                only_mechanical=int(bool(a["mechanical_fail"]) and not a["offered_fail"]),
                both=int(bool(a["mechanical_fail"] and a["offered_fail"])),
                only_proposals=int(bool(a["offered_fail"]) and not a["mechanical_fail"]),
                neither=int(not (a["offered_fail"] or a["mechanical_fail"])),
            )
        differences = {}
        for k in ("fixed", "local", "model", "raw_tail", "fixed_tail"):
            delta = Counter()
            for seed in range(SEEDS):
                distinct = defaultdict(int)
                for key in keys:
                    ranks = analysis[key]["times"]
                    diff = int(bool(ranks["joint"][seed])) - int(bool(ranks[k][seed]))
                    delta.update(["win" if diff > 0 else "loss" if diff < 0 else "tie"])
                    distinct[rows[key]["trial"]["task"]] += diff
                delta.update(
                    [
                        "seed_win"
                        if sum(distinct.values()) > 0
                        else "seed_loss"
                        if sum(distinct.values()) < 0
                        else "seed_tie"
                    ]
                )
            differences[k] = delta
        result[group] = {
            "n": len(keys),
            "arms": counts,
            "representation": combined,
            "joint_vs": differences,
        }
    return result


def run(create=False, sealed=True):
    rows = evidence.starts(ledger.records())
    groups = evidence.read()
    scores = parse_json(grading.REPORT.read_text("utf8"))
    if sealed:
        tests = {k: trial(r, groups[r["trial"]["task"]]) for k, r in rows.items()}
    else:
        check(not create, "cannot replace")
        tests = parse_json(ROTATIONS.read_text("utf8"))["trials"]
    data = {
        "matrix": text_hash(evidence.MATRIX),
        "outcomes": text_hash(grading.REPORT),
        "trials": tests,
        "best": {k: frontier(g) for k, g in groups.items()},
        "seeds": SEEDS,
        "summary": summary(rows, groups, scores, tests),
    }
    publish_or_check(ROTATIONS, data, create)
    for k, v in data["summary"].items():
        print(
            k,
            v["n"],
            {a: z["6"]["sum"] / SEEDS for a, z in v["arms"].items()},
            dict(v["representation"]),
        )


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    p.add_argument("--tables", action="store_true")
    a = p.parse_args()
    run(a.create, not a.tables)
