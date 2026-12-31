"""Pair two independent interventions and test the same four inputs on both revisions."""

from collections import defaultdict

from discovery.record import digest, encode
from engineering.workspace import revision
from premise_agent.bench import MODULE
from premise_agent.domain import accepts, changes, edit, path_text, walk
from premise_agent.search import pool
from premise_feedback import candidates


def interventions(job, *, max_pairs=24000):
    """Generate before observing the oracle. Each swap touches a different scalar site."""
    points = job.points()
    leaves = [dict(walk(x)) for x in points]
    exchanges = defaultdict(list)
    swaps = {}
    for i, path, x, origin in pool(job):
        if origin != "swap":
            continue
        value = dict(walk(x))[path]
        if any(isinstance(v, (dict, list)) for v in (leaves[i][path], value)):
            continue
        site = path_text(path)
        swaps.setdefault(encode(x), dict(control=i, path=site, input=x))
        exchanges[i].append((path, site, value, x))
    insertions = list(candidates(job))
    if sum(len(exchanges[z["control"]]) for z in insertions) > max_pairs:
        raise ValueError("too many pairs of interventions")
    seen = set(map(encode, points)) | set(swaps) | {encode(z["input"]) for z in insertions}
    pairs = []
    for z in insertions:
        for path, site, value, swap in exchanges[z["control"]]:
            if site == z["path"]:
                continue
            x = edit(z["input"], path, value)
            key = encode(x)
            if key in seen or not accepts(job.spec, x):
                continue
            seen.add(key)
            pairs.append(
                {
                    **z,
                    "edits": [z["path"], site],
                    "input": x,
                    "only_insert": z["input"],
                    "only_swap": swap,
                }
            )
    return {"swap": list(swaps.values()), "insert": insertions, "both": pairs}


def corners(job, choice):
    """Keep the public anchor first and the paired change last."""
    return [
        job.points()[choice["control"]],
        choice["only_swap"],
        choice["only_insert"],
        choice["input"],
    ]


def verify_change(bench, previous, code, choice, first, proof):
    """Establish when the fault appeared. A repeat failure alone cannot answer that."""
    points = corners(bench.job, choice)
    if (
        not proof
        or len(set(map(encode, points))) != 4
        or digest({k: v for k, v in proof.items() if k != "certificate"})
        != proof.get("certificate")
    ):
        return None
    base, swap, insertion, pair = points
    x, y = changes(base, swap), changes(base, insertion)
    if not (
        len(x) == len(y) == 1
        and x != y
        and changes(swap, pair) == y
        and changes(insertion, pair) == x
    ):
        return None
    before = bench.read(previous, points, "paired.before")
    after = bench.read(code, points, "paired.after")
    if (
        before != bench.read(previous, points, "paired.before.repeat")
        or after != bench.read(code, points, "paired.after.repeat")
        or any(
            a["state"] == "unknown"
            or b["state"] == "unknown"
            or encode(a["reference"]) != encode(b["reference"])
            for a, b in zip(before, after, strict=True)
        )
        or encode(first) != encode(before[-1])
        or encode(proof["control"]) != encode(after[0])
        or encode(proof["repeat"]) != encode(after[-1])
        or before[0]["state"] != "same"
        or after[0]["state"] != "same"
        or after[-1]["state"] != "different"
        or proof["job"] != bench.job.binding()
        or proof["revision"] != revision({MODULE: code})
    ):
        return None
    evidence = dict(
        candidate=proof["certificate"],
        previous=revision({MODULE: previous}),
        status="introduced" if before[-1]["state"] == "same" else "persistent",
        isolated=all(r["state"] == "same" for r in before[:-1] + after[:-1]),
        before=before,
        after=after,
    )
    return {"certificate": digest(evidence), **evidence}
