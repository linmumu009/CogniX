"""How often can experiments designed on a clean copy find a later, unseen mistake?"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from collections import Counter
import json

from checks.engineering.ledger import check, text_hash
from checks.responsibility.ledger import RECEIPTS, records
from checks.responsibility.corpus import get
from checks.responsibility.sources import MODULES
from checks.responsibility.variants import paired
from engineering.runner import Data, failures, run_tests
from engineering.workspace import revision
from responsibility.lab import Files, Lab

from . import repository
from .source import HERE
from .independent import reconstruct
from .transfer import programs
from .mutations import EDITS, Error, questions
from .compatibility import publish_or_check

PANEL = HERE / "panel.json"
FILE = HERE / "portability.json"


def variant(k: str, e: Error) -> Files:
    f = paired(k, False)
    path = next(iter(f))
    check(f[path].count(e.before) == 1, "unexpected mutation site")
    f[path] = f[path].replace(e.before, e.after)
    check(f != paired(k, True) and f != get(k).base, "duplicate omission")
    return f


def additions(k: str) -> Files:
    return {"challenge." + n: v for n, v in questions(k).items()}


def calibrate(k: str, e: Error | None, engine=None) -> Data:
    t = get(k)
    f = paired(k, False) if e is None else variant(k, e)
    tests = additions(k)
    if engine is not None:
        engine.key = k + "." + (e.name if e else "control")
        engine.stage = "mutants"
    result = (engine.cases if engine else run_tests)(
        f, {**t.public, **t.fixed, **t.hidden, **tests}
    )
    check(len(result) == sum(map(len, (t.public, t.fixed, t.hidden, tests))), "case collision")

    def fail(suite):
        return failures({i: result[i] for i in suite})

    check(not fail(t.public), "mutant already visible to initial acceptance")
    expected = {"challenge." + e.name: "mismatch"} if e else {}
    check(fail(tests) == expected, "missing or ambiguous witness")
    observed = repository.evaluate(k, f)
    if engine is not None:
        engine.original(k, f, observed)
    old = repository.failures(observed)
    if e is None:
        check(not fail(t.fixed) and not fail(t.hidden) and not old, "broken control")
    return {
        "task": k,
        "issue": e.name if e else None,
        "revision": revision(f),
        "fixed": fail(t.fixed),
        "hidden": fail(t.hidden),
        "old": old,
        "additional": expected,
    }


def panel(engine=None) -> Data:
    check(
        set(EDITS) == set(MODULES) and all(len(v) == 3 for v in EDITS.values()), "incomplete panel"
    )
    items = [(k, e) for k in EDITS for e in (None, *EDITS[k])]
    if engine is None:
        with ThreadPoolExecutor(4) as pool:
            table = list(pool.map(lambda pair: calibrate(*pair), items))
    else:
        table = [calibrate(*pair, engine) for pair in items]
    check(len(set(t["revision"] for t in table)) == len(items), "duplicate variant")
    return {"source": text_hash(HERE / "mutations.py"), "copies": table}


def sites(row: Data, engine=None) -> Data:
    tr = row["trial"]
    k = tr["name"]
    check(tr["start"] == "control" and tr["panel"] == "paired", "invalid donor")
    check(row["initial"] == revision(paired(k, False)), "wrong donor version")
    valid = [p["item"] for p in programs(row) if p["source_status"] == "clear"]
    lab = engine.lab() if engine else Lab()
    outcomes = []
    for e in EDITS[k]:
        change = get(k).change(variant(k, e))
        if engine is not None:
            engine.key = tr["key"] + "-" + e.name
            engine.stage = "portable"
        result = lab.study(change, valid[:3]) + lab.study(change, valid[3:])
        check(len(result) == len(valid), "lost probe")
        outcomes.append(
            {
                "revision": revision(change.current),
                "issue": e.name,
                "hits": [i for i, x in enumerate(result) if x["status"] == "witness"],
                "result": result,
            }
        )
    return {
        "key": tr["key"],
        "task": k,
        "wave": tr["wave"],
        "offered": len(valid),
        "cells": lab.cost["cells"],
        "outcomes": outcomes,
    }


def measure(rows: list[Data], engine=None) -> Data:
    copies = {}
    donors = []
    for r in rows:
        t = r["trial"]
        if t["name"] not in EDITS or not r["arms"]:
            continue
        if t["start"] == "control":
            donors.append(r)
        for f in reconstruct(r).values():
            key = revision(f)
            if key in copies:
                check(copies[key] == (t["name"], f), "ambiguous copy")
            copies[key] = (t["name"], f)

    def assess(pair):
        k, f = pair
        if engine is not None:
            engine.key = k
            engine.stage = "extra"
        tests = additions(k)
        return revision(f), failures((engine.cases if engine else run_tests)(f, tests))

    if engine is None:
        with ThreadPoolExecutor(4) as pool:
            extra = dict(pool.map(assess, copies.values()))
            banks = list(pool.map(sites, donors))
    else:
        extra = dict(map(assess, copies.values()))
        banks = [sites(r, engine) for r in donors]
    return {"extra": extra, "banks": banks}


def summarize(data: Data, p: Data, strict: bool = False) -> Data:
    flaws = {v["revision"]: v for v in p["copies"] if v["issue"] and (not strict or not v["old"])}
    a = Counter()
    per_issue = Counter()
    for item in data["banks"]:
        for v in item["outcomes"]:
            if v["revision"] not in flaws:
                continue
            found = bool(v["hits"])
            manual = bool(flaws[v["revision"]]["fixed"])
            a.update(
                n=1,
                detected=int(found),
                fixed=int(manual),
                both=int(found and manual),
                complement=int(found and not manual),
                unused=int(not item["offered"]),
            )
            per_issue[v["revision"]] += int(found)
    check(set(per_issue) == set(flaws), "missing held-out target")
    return {
        **a,
        "unique": len(flaws),
        "ever": sum(x > 0 for x in per_issue.values()),
        "always": sum(x == 3 for x in per_issue.values()),
        "fixed_unique": sum(bool(v["fixed"]) for v in flaws.values()),
        "extra_unique": sum(x > 0 and not flaws[k]["fixed"] for k, x in per_issue.items()),
    }


def run(create=False, calibration=False, engine=None):
    if calibration:
        p = panel(engine)
        publish_or_check(PANEL, p, create)
        cases = [x for x in p["copies"] if x["issue"]]
        print(len(cases), "variants", sum(not x["old"] for x in cases), "pass older checks")
        return

    p = json.loads(PANEL.read_bytes())
    check(text_hash(HERE / "mutations.py") == p["source"], "panel changed")
    out = {"receipts": text_hash(RECEIPTS), "panel": text_hash(PANEL), **measure(records(), engine)}
    check(len(out["banks"]) == 48, "missing sources")
    publish_or_check(FILE, out, create)
    for strict in (False, True):
        print("stronger" if strict else "all", summarize(out, p, strict))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--create", action="store_true")
    parser.add_argument("--calibrate", action="store_true")
    flags = parser.parse_args()
    run(flags.create, flags.calibrate)
