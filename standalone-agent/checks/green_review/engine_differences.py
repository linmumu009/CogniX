"""Investigate all eight recorded comparison errors without replacing the original report."""

from __future__ import annotations

import argparse
import json
from checks.engineering.ledger import check, text_hash
from checks.responsibility.ledger import RECEIPTS, records
from checks.responsibility.corpus import get
from discovery.record import encode, digest
from engineering.workspace import revision
from engineering.runner import run_tests
from responsibility.lab import cells, worker, verdict
from .engines import FILE as ENGINES, same_cell
from .compatibility import publish_or_check
from .independent import reconstruct
from .source import HERE

FILE = HERE / "exceptions.json"


def compile_fails(src: str) -> str:
    # Run only inside the isolated guest VM. No module or proposal is evaluated here.
    text = encode("return (async()=>{" + src + "\n})()")
    return (
        "try {new Function('load','same','rejects'," + text + "); return false;}"
        "catch(e){return e.name==='SyntaxError';}"
    )


def parse_checks(body: str):
    expected = {"error": "exception"}
    check(body.count("let stress=") == 1, "different declaration")
    # Change the outer parameter name only in a parse-only control.
    check(body.count("async(stress)=>") == 1, "different capture")
    alternative = body.replace("async(stress)=>", "async(condition)=>")
    return {
        "raw": body,
        "wrapped": same_cell(body, expected),
        "raw_syntax": compile_fails(body),
        "wrapped_syntax": compile_fails(same_cell(body, expected)),
        "renamed_syntax": compile_fails(alternative),
    }


def run(rows, v8=None):
    recorded = json.loads(ENGINES.read_bytes())
    check(recorded["receipts"] == text_hash(RECEIPTS), "different receipts")
    r = next(x for x in rows if x["trial"]["key"] == "g067")
    change = get(r["trial"]["name"]).change(reconstruct(r)["initial"])
    turn = r["arms"]["discover"]["investigations"][0]
    result = []
    expected = {
        "raw": "exception",
        "wrapped": "exception",
        "raw_syntax": "pass",
        "wrapped_syntax": "pass",
        "renamed_syntax": "mismatch",
    }
    differences = []
    for i in (0, 2):
        experiment = turn["experiments"][i]
        jobs = cells(change, experiment)
        obs = worker(change, jobs)
        ref = turn["results"][i]
        check(obs == ref["observations"] == [{"error": "exception"}] * 4, "raw observations")
        check(ref["status"] == verdict(experiment["kind"], obs) == "invalid", "unexpected verdict")
        for j, (rev, body) in enumerate(jobs):
            files = change.current if rev else change.base
            checks = parse_checks(body)
            status = run_tests(files, checks)
            check(status == expected, "unexpected QuickJS parser status")
            if v8:
                check(status == v8(files, checks), "unexpected Chrome parser status")
            diff = {
                "expected": "pass",
                "group": "cells",
                "program": digest(checks["wrapped"]),
                "received": "exception",
                "stage": "live",
                "test": str(4 * i + j),
                "trial": "g067",
                "version": revision(files),
            }
            differences.append(diff)
            result.append(
                {
                    "cell": diff["test"],
                    "raw": digest(body),
                    "wrapped": diff["program"],
                    "version": diff["version"],
                    "result": status,
                }
            )
    check(
        sorted(map(digest, differences)) == sorted(map(digest, recorded["differences"])),
        "unexplained comparison differences",
    )
    return {"engines": text_hash(ENGINES), "trial": "g067", "cells": result}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--browser", action="store_true")
    parser.add_argument("--create", action="store_true")
    flags = parser.parse_args()
    if flags.browser:
        from checks.engineering_v8 import browser

        with browser() as (version, v8):
            out = run(records(), v8)
            print(version, "parser checks", len(out["cells"]))
    else:
        check(not flags.create, "first verify both engines")
        out = run(records())
    publish_or_check(FILE, out, flags.create)
