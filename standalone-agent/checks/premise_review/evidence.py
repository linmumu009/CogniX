"""Offline common challenge set. Never grant access to outcomes during discovery."""

from __future__ import annotations

from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from itertools import product

from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.premises import ledger, tasks, pairs
from decision_agent.model import parse_json
from discovery.record import digest, encode
from engineering.workspace import revision
from premise_agent import propose, domain
from premise_agent.bench import batch, compare, MODULE
from premise_agent.search import Search
from .history import HERE

MATRIX = HERE / "matrix.json"
CROSS = HERE / "matrix_engines.json"


def reply(row, use):
    return row["calls"][row["uses"][use]]["reply"]


def editions(row):
    t = row["trial"]
    key = t["task"]
    job = tasks.get(key)
    if t["origin"] == "live":
        initial, reason = propose.apply(job.legacy, reply(row, "draft"))
        check(reason == row["initial"]["draft"], "different draft")
    else:
        initial = pairs.controlled(key, t["origin"] == "paired-b")
    check(row["initial"]["revision"] == revision({MODULE: initial}), "initial bytes")
    codes = {"start": initial}
    for k, p in row["paths"].items():
        if k + ".repair" in row["uses"]:
            code, reason = propose.apply(initial, reply(row, k + ".repair"))
            check(p["attempt"] == reason, "different edit")
            if code:
                check(p["revision"] == revision({MODULE: code}), "replacement bytes")
                codes[k] = code
    return codes


def starts(rows):
    return {r["trial"]["key"]: r for r in rows if r["paths"]}


def task_rows(rows):
    tasks = defaultdict(list)
    for r in starts(rows).values():
        tasks[r["trial"]["task"]].append(r)
    return sorted(tasks.items())


def subedits(job, probe):
    x = job.points()[probe["control"]]
    y = probe["input"]
    delta = domain.changes(x, y)
    check(1 <= len(delta) <= 6, "probe edit cap")
    for mask in product((False, True), repeat=len(delta)):
        candidate = y
        if not any(mask):
            continue
        for keep, path in zip(mask, delta, strict=True):
            if not keep:
                candidate = domain.restore_one(x, candidate, path)
        if domain.accepts(job.spec, candidate):
            yield sum(mask), candidate


def initial_search(row, code):
    j = tasks.get(row["trial"]["task"])
    s = Search(j, j.legacy, code)
    valid, rejected = propose.proposals(s, reply(row, "proposal"))
    check(rejected == row["review"]["model"]["rejected"], "different rejected proposals")
    return s, valid


def common(key, rows):
    """Document the exact population independently of all outcomes."""
    job = tasks.get(key)
    by_key = {}
    codes = {}
    versions = {}
    sources = defaultdict(set)

    def add(tag, p):
        token = encode(p)
        by_key[token] = p
        sources[tag].add(token)

    for row in rows:
        k = row["trial"]["key"]
        versions[k] = {}
        code = editions(row)
        for name, src in code.items():
            rid = revision({MODULE: src})
            versions[k][name] = rid
            codes[rid] = src
        s, offers = initial_search(row, code["start"])
        for rec in s.candidates:
            add("machine", rec["input"])
        for rec in offers:
            add("proposed", rec["input"])
            for n, v in subedits(job, rec):
                if encode(v) not in s.skip:
                    add("subsets", v)
        for r in row["review"].values():
            for p in r["selected"]:
                add("visited", p["input"])
        for arm, path in row["paths"].items():
            for r in path["steps"].get("follow", {}).values():
                for p in r["selected"]:
                    add("follow", p["input"])
                    for _, v in subedits(job, p):
                        if encode(v) not in s.skip:
                            add("subsets", v)
    ordered = sorted(by_key)
    check(not set(ordered).intersection(map(encode, job.points())), "calibration call in audit")
    targets = [by_key[p] for p in ordered]
    tags = {k: [i for i, p in enumerate(ordered) if p in v] for k, v in sources.items()}
    return targets, tags, codes, versions


def matrix(args, engine=None):
    key, rows = args
    t = tasks.PORTS[key]
    if engine:
        engine.key = key
    x, tags, codes, versions = common(key, rows)
    ref = batch(tasks.build(t.package, t.legacy), x, engine, "audit.vendor")
    observations = {}
    for rid, source in sorted(codes.items()):
        out = batch({MODULE: source}, x, engine, "audit.delivery")
        states = [compare(a, b) for a, b in zip(ref, out, strict=True)]
        observations[rid] = {
            "digest": digest(out),
            "errors": [i for i, v in enumerate(states) if v == "different"],
            "unknown": [i for i, v in enumerate(states) if v == "unknown"],
        }
    # Map the live observations back to exactly the same program/input, without
    # treating a missing reading or non-executing version as supporting evidence.
    index = {encode(p): i for i, p in enumerate(x)}
    for row in rows:
        ids = versions[row["trial"]["key"]]
        for name, views in [("start", row["review"])] + [
            (s, p["steps"].get("follow", {})) for s, p in row["paths"].items()
        ]:
            for r in views.values():
                ob = observations[ids[name]]
                for reading in r["measurements"]:
                    i = index[encode(reading["input"])]
                    actual = (
                        "different"
                        if i in ob["errors"]
                        else "unknown"
                        if i in ob["unknown"]
                        else "same"
                    )
                    check(
                        actual == reading["state"]
                        and encode(ref[i]) == encode(reading["reference"]),
                        "changed observation",
                    )
    return {
        "inputs": x,
        "sources": tags,
        "reference": digest(ref),
        "versions": versions,
        "observations": observations,
    }


def run(create=False, engine=None):
    args = task_rows(ledger.records())
    if engine:
        groups = [matrix(a, engine) for a in args]
    else:
        with ThreadPoolExecutor(4) as pool:
            groups = list(pool.map(matrix, args))
    data = {
        "archive": text_hash(ledger.RECEIPTS),
        "groups": dict(zip([k for k, _ in args], groups, strict=True)),
    }
    publish_or_check(MATRIX, data, create and engine is None)
    if engine:
        publish_or_check(CROSS, {"matrix": digest(data), **engine.report()}, create)
        check(not engine.different, "different browser measurements")
    print(
        len(groups),
        sum(len(g["inputs"]) for g in groups),
        sum(len(g["inputs"]) * (1 + len(g["observations"])) for g in groups),
    )


@lru_cache(None)
def read():
    entry = parse_json(MATRIX.read_text("utf8"))
    check(entry["archive"] == text_hash(ledger.RECEIPTS), "other population")
    return entry["groups"]


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    p.add_argument("--cross", action="store_true")
    a = p.parse_args()
    if a.cross:
        from checks.engineering_v8 import browser
        from checks.green_review.engines import Engines

        with browser() as (_, v8):
            run(a.create, Engines(v8))
    else:
        run(a.create)
