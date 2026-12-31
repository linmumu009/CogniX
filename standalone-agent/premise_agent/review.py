"""Operational decision. Authority is restricted to the signed compatibility domain."""

from __future__ import annotations

from discovery.record import digest, encode
from engineering.workspace import revision
from .bench import Bench, MODULE
from .search import Search
from .propose import scout, proposals, repair, apply

WIDTH = 3
LIMIT = WIDTH * 2


def select_suggestions(suggested, seen):
    """Rank by grounding, compactness and diversity. Never treat the model's claim as evidence."""
    existing = {encode(p["input"]) for p in seen}
    prior = {r["site"].split("/")[1] for r in seen}
    chosen = []
    while len(chosen) < WIDTH:
        left = [p for p in suggested if encode(p["input"]) not in existing]
        if not left:
            break

        def score(p):
            site = p["site"].split("/")[1]
            return (
                int(p["anchor"] in p["lines"]) * 3
                + 2 * (site not in prior)
                + int(bool(p["split"]))
                + 2 * (len(p["edits"]) == 1)
            )

        picked = max(left, key=score)
        existing.add(encode(picked["input"]))
        prior.add(picked["site"].split("/")[1])
        chosen.append(picked)
    return chosen


def examine(bench: Bench, code, search, policy, offer, seed=0):
    if policy not in ("fixed", "local", "model", "joint"):
        raise ValueError("unknown policy")
    selected = []
    observed = []
    tested = False
    rejected = []
    proof = None
    index = None
    cells = 0
    for wave in range(2):
        extra = []
        if policy == "model" or (policy == "joint" and wave == 1):
            proposed, rejected = offer()
            tested = True
            if policy == "joint":
                extra = select_suggestions(proposed, selected)
            else:
                extra = proposed[wave * WIDTH : (wave + 1) * WIDTH]
                picked = {encode(p["input"]) for p in selected}
                extra = [r for r in extra if encode(r["input"]) not in picked]
        if len(extra) < WIDTH:
            kind = "fixed" if policy in ("fixed", "model") else "local"
            extra += search.choose(kind, WIDTH - len(extra), selected + extra, seed)
        readings = bench.read(code, [p["input"] for p in extra], "challenge")
        cells += 2 * len(readings)
        selected += extra
        offset = len(observed)
        observed += readings
        for i, (p, reading) in enumerate(zip(extra, readings, strict=True), offset):
            if reading["state"] == "different":
                proof = bench.certify(code, p["control"], reading)
                cells += 6
                if proof:
                    index = i
                    break
        if proof:
            break
    keys = set(encode(r["input"]) for r in observed)
    if len(keys) != len(observed) or len(observed) > LIMIT or keys & search.skip:
        raise ValueError("invalid or repeated evidence")
    return {
        "policy": policy,
        "selected": selected,
        "measurements": observed,
        "consulted": tested,
        "rejected": rejected,
        "proof": proof,
        "index": index,
        "cells": cells,
    }


def investigate(bench, before, code, passed, ask, kinds):
    search = Search(bench.job, before, code, passed)
    offer = None

    def supply():
        nonlocal offer
        if offer is None:
            offer = proposals(search, ask(scout(bench.job, before, code, passed)))
        return offer

    return {k: examine(bench, code, search, k, supply) for k in kinds}


def counts(readings):
    return {s: sum(x["state"] == s for x in readings) for s in ("same", "different", "unknown")}


def deliver(bench, code, review, ask_repair, ask_scout):
    """One remedy. Public acceptance and the initial measurements cannot be weakened."""
    if review["policy"] not in ("fixed", "joint"):
        raise ValueError("diagnostic arm")
    result = {"release": "keep", "steps": {}, "cells": 0}
    if not review["proof"]:
        result["reason"] = "no_authorized_counterexample"
        return result, None
    record = review["proof"]
    readings = review["measurements"]
    issue = readings[review["index"]]
    if (
        record["certificate"] != digest({k: v for k, v in record.items() if k != "certificate"})
        or record["job"] != bench.job.binding()
        or record["revision"] != revision({MODULE: code})
        or encode(record["repeat"]) != encode(issue)
    ):
        raise ValueError("stale counterexample")
    # A stored digest alone cannot authorize a delivery decision.
    verified = bench.certify(code, review["selected"][review["index"]]["control"], issue)
    result["cells"] += 6
    if not verified or encode(verified) != encode(record):
        raise ValueError("counterexample is not reproducible")
    result.update(release="hold", reason="no_repair")
    updated, status = apply(code, ask_repair(repair(bench.job, code, issue)))
    result["attempt"] = status
    if updated is None:
        return result, None
    work = result["steps"]
    result["revision"] = revision({MODULE: updated})
    work["public"] = bench.green(updated)
    result["cells"] += 2 * len(work["public"])
    if any(x["state"] != "same" for x in work["public"]):
        result["reason"] = "acceptance"
        return result, updated
    previous = [r["input"] for r in readings]
    work["retained"] = bench.read(updated, previous, "retained")
    result["cells"] += 2 * len(previous)
    if work["retained"][review["index"]]["state"] != "same":
        result["reason"] = "witness"
        return result, updated
    if any(r["state"] != "same" for r in work["retained"]):
        result["reason"] = "retained"
        return result, updated
    # Same replacement for both follow-ups. Only one is binding for the given arm.
    work["follow"] = investigate(
        bench, code, updated, previous, ask_scout, ("fixed", "joint", "local")
    )
    actual = work["follow"][review["policy"]]
    result["cells"] += actual["cells"]
    if actual["proof"]:
        result["reason"] = "new_evidence"
    else:
        result.update(release="replace", reason="rechecked")
    for k, follow in work["follow"].items():
        # After the decision, check whether a failure was introduced by this very repair.
        if follow["proof"]:
            pt = follow["proof"]["repeat"]["input"]
            follow["prior"] = bench.read(code, [pt], "attribution")[0]
    return result, updated
