"""Calibration data are provenance checks and cannot select a policy arm."""
from __future__ import annotations
import argparse
from concurrent.futures import ThreadPoolExecutor

from adjudication.proposals import review, revision_request
from adjudication.review import actual, mismatches
from checks.engineering.ledger import check
from checks.green_review.compatibility import publish_or_check
from checks.green_review.engines import Engines
from discovery.record import digest
from engineering.bridge import safe
from engineering.runner import run_tests, failures
from engineering.workspace import revision
from . import source, tickets, downstream, lab, callers

FILE = source.HERE / "calibration.json"


def grid(k, f, engine=None):
    m = tickets.get(k).mandate
    values = lab.batches(k, f, [x.point for x in m.cells], False, engine)
    failed = []
    missing = []
    for c, r in zip(m.cells, values, strict=True):
        v = actual(m, r)
        if v is None:
            missing.append(list(c.point))
        elif mismatches(c, v):
            failed.append(list(c.point))
    return {
        "contradictions": failed,
        "unreadable": missing,
        "values": digest(values),
        "control": values[0],
    }


def calibration(k, engine=None):
    t = tickets.get(k)
    suite = {**t.public, **downstream.hidden(k)}
    check(len(suite) == len(t.public) + 3 and not lab.changed(k, t), "invalid scope")
    run = engine.cases if engine else run_tests
    out = {"task": t.mandate.identity, "cells": len(t.mandate.cells)}
    if engine:
        engine.key = k
    for version in ("parent", "release", "disabled"):
        if engine:
            engine.stage = version
        f = lab.MISSING if version == "disabled" else source.files(k, version)
        results = run(callers.link(k, f), suite)
        if version == "disabled":
            check(failures({x: results[x] for x in t.public}), "no caller effect: " + k)
            check(
                (results["upstream"] == "pass") == (k == "storage"), "incorrect intervention: " + k
            )
            ctrl = lab.batches(k, f, [t.mandate.cells[0].point], True, engine)
            check(
                ctrl == [{"value": {"missing_module": "disabled"}}], "control bypasses target " + k
            )
            out["removed_control"] = ctrl
            out[version] = results
            continue
        check(
            failures(results) == ({"upstream": "mismatch"} if version == "parent" else {}),
            "weak contrast " + k,
        )
        g = grid(k, f, engine)
        check(
            not g["unreadable"]
            and bool(g["contradictions"]) == (version == "parent")
            and list(t.mandate.cells[0].point) not in g["contradictions"],
            "unusable projection " + k,
        )
        for q in [
            review(t.mandate, f, t.public, t.output, g["control"]["value"]),
            revision_request(t.mandate, f, t.public),
        ]:
            check(safe(q), "out-of-scope request")
        out[version] = {"revision": revision(f), "tests": results, **g}
    return out


def validate():
    with ThreadPoolExecutor(4) as pool:
        tasks = dict(zip(source.CASES, pool.map(calibration, source.CASES), strict=True))
    check(
        len({t[v]["revision"] for t in tasks.values() for v in ("parent", "release")})
        == 2 * len(tasks),
        "duplicate",
    )
    return tasks


def dual():
    from checks.engineering_v8 import browser

    with browser() as (_, run):
        engine = Engines(run)
        data = {k: calibration(k, engine) for k in source.CASES}
        return {"tasks": data, "counts": dict(engine.counters), "disagreements": engine.different}


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    args = p.parse_args()
    data = dual()
    print(data["counts"], "differences", len(data["disagreements"]))
    check(not data["disagreements"], "inspect engines")
    publish_or_check(FILE, data, args.create)
