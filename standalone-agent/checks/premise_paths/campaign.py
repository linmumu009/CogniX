"""Use each original finding exactly as observed. No hidden inputs or scores at this stage."""

from checks.engineering.ledger import check
from checks.premises import campaign as primary, tasks
from checks.premise_review.evidence import editions
from discovery.record import digest, encode
from engineering.bridge import safe
from engineering.workspace import revision
from premise_agent import propose, review
from premise_agent.bench import MODULE
from .decision import gate

SEARCH = ("fixed", "joint", "local", "model")
RECHECK = ("fixed", "local")


def no_call(_):
    raise ValueError("the two follow-ups are local")


def finish(bench, code, r, answer):
    """The same public, retained and new checks must apply even if the repair is borrowed."""
    readings = r["measurements"]
    failed = readings[r["index"]]
    confirmed = bench.certify(code, r["selected"][r["index"]]["control"], failed)
    check(confirmed and encode(confirmed) == encode(r["proof"]), "counterexample drift")
    result = {"cells": 6, "reason": "no_repair", "steps": {}}
    updated, attempt = propose.apply(code, answer(propose.repair(bench.job, code, failed)))
    result.update(attempt=attempt)
    if updated is None:
        return result, None
    result["revision"] = revision({MODULE: updated})
    work = result["steps"]
    work["public"] = bench.green(updated)
    result["cells"] += 2 * len(work["public"])
    if any(z["state"] != "same" for z in work["public"]):
        result["reason"] = "acceptance"
        return result, updated
    previous = [z["input"] for z in readings]
    work["retained"] = bench.read(updated, previous, "retained")
    result["cells"] += 2 * len(previous)
    if work["retained"][r["index"]]["state"] != "same":
        result["reason"] = "witness"
        return result, updated
    if any(z["state"] != "same" for z in work["retained"]):
        result["reason"] = "retained"
        return result, updated
    result["reason"] = "eligible"
    work["follow"] = review.investigate(bench, code, updated, previous, no_call, RECHECK)
    return result, updated


def previous(path):
    result = {k: v for k, v in path.items() if k not in ("release", "steps")}
    result["steps"] = {k: v for k, v in path["steps"].items() if k != "follow"}
    if "follow" in path["steps"]:
        result["steps"]["follow"] = {
            k: {s: x for s, x in path["steps"]["follow"][k].items() if s != "prior"}
            for k in RECHECK
        }
        result["cells"] -= path["steps"]["follow"][path["policy"]]["cells"]
        result["reason"] = "eligible"
    return {k: v for k, v in result.items() if k != "policy"}


def run(a, ask, contract, engine=None):
    key = a["trial"]["key"]
    if engine:
        engine.key = key
    b = primary.Calls("b" + key, contract, ask)
    row = {
        "contract": contract,
        "trial": a["trial"],
        "prior": digest(a),
        "calls": b.calls,
        "uses": {},
        "arms": {},
    }
    codebook = {}
    if not a["paths"]:
        return row, codebook
    bench = primary.bench_for(a["trial"]["task"], engine)
    code = editions(a)["start"]
    codebook["start"] = code
    row["gate"] = gate(tasks.get(a["trial"]["task"]), code, a["review"])

    def answer(k):
        def choose(q):
            check(safe(q) and k not in row["uses"], "bad prompt")
            for n, c in enumerate(a["calls"]):
                if c["purpose"] == "repair" and c["debit"]["request"] == digest(q):
                    row["uses"][k] = ["primary", n]
                    return c["reply"]
            check(k not in a["paths"], "would resample a primary reply")
            result = b.send(k, "repair")(q)
            row["uses"][k] = ["extra", b.uses[k]]
            return result

        return choose

    for k in SEARCH:
        r = a["review"][k]
        if not r["proof"]:
            row["arms"][k] = {"reason": "keep", "cells": 0, "steps": {}}
            continue
        if k in a["paths"]:
            path = a["paths"][k]
            witness = r["measurements"][r["index"]]
            answer(k)(propose.repair(bench.job, code, witness))
            row["arms"][k] = previous({**path, "policy": k})
            if "revision" in path:
                codebook[k] = editions(a)[k]
            continue
        res, updated = finish(bench, code, r, answer(k))
        row["arms"][k] = res
        if updated:
            codebook[k] = updated
        for earlier in ("fixed", "joint"):
            p = a["review"][earlier]
            if encode(r["measurements"]) == encode(p["measurements"]) and r["index"] == p["index"]:
                check(encode(res) == encode(row["arms"][earlier]), "identical experience changed")
    check(
        all(x["purpose"] == "repair" for x in b.calls) and len(b.calls) <= 2 and safe(row),
        "extra query",
    )
    return row, codebook


def replay(a, row, engine=None):
    billed = dict(enumerate(row["calls"]))

    def send(key, stage, i, q):
        call = billed.pop(stage)
        return {k: call[k] for k in ("debit", "reply", "us")}

    restored, code = run(a, send, row["contract"], engine)
    check(not billed and encode(row) == encode(restored), "cannot rebuild second study")
    return code
