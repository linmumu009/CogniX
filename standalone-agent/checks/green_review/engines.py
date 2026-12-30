"""Replay actual observations in a separate JS engine. Discrepancies never change decisions."""
from __future__ import annotations
import argparse
from collections import Counter, defaultdict
import json

from checks.engineering.ledger import check, text_hash, write_json
from checks.engineering_v8 import browser, WORKER
from checks.responsibility.campaign import schedule
from checks.responsibility.corpus import ALL, get
from checks.responsibility.grading import replay, judge, counterfactual, GRADES
from checks.responsibility.ledger import records, RECEIPTS
from checks.responsibility.sources import project
from checks.responsibility.variants import paired
from discovery.record import digest, encode
from engineering.runner import run_tests
from engineering.workspace import revision
from responsibility.lab import Lab, worker
from .source import HERE
from .packages import bundled, suites, run_all
from .repository import repo_suite
from .compatibility import FILE as COMPAT

FILE = HERE / "engines.json"


def same_cell(src: str, want: dict) -> str:
    # The program returns a serialized observation. Results never become literals
    # in model-supplied code. Encode twice to avoid treating special keys as syntax.
    return (
        "const expected=JSON.parse(" + encode(encode(want)) + ");\n"
        "let value;\ntry{value=await (async()=>{\n"
        + src
        + "\n})();}catch{return expected.error==='exception';}\n"
        "if(typeof value!=='string'||value.length>1800)return expected.error==='observation';\n"
        "try{const actual=JSON.parse(value);return 'value' in expected&&same(actual,expected.value);}"
        "catch{return expected.error==='observation';}"
    )


class Engines:
    def __init__(self, v8):
        self.v8 = v8
        self.counters = Counter()
        self.different = []
        self.stage = ""
        self.key = ""

    def compare(self, files, group, want, jobs):
        if not jobs:
            return
        result = self.v8(files, jobs)
        self.counters[self.stage + "." + group] += len(result)
        check(want.keys() == result.keys(), "missing browser results")
        for k, v in want.items():
            if v != result[k]:
                self.different.append(
                    {
                        "trial": self.key,
                        "stage": self.stage,
                        "group": group,
                        "test": k,
                        "version": revision(files),
                        "expected": v,
                        "received": result[k],
                        "program": digest(jobs[k]),
                    }
                )

    def cases(self, files, tests):
        status = run_tests(files, tests)
        self.compare(files, "checks", status, tests)
        return status

    def observe(self, c, jobs):
        observations = worker(c, jobs)
        grouped = defaultdict(dict)
        for i, ((rev, body), expected) in enumerate(zip(jobs, observations, strict=True)):
            grouped[rev][str(i)] = same_cell(body, expected)
        for rev, j in grouped.items():
            self.compare(c.current if rev else c.base, "cells", dict.fromkeys(j, "pass"), j)
        return observations

    def lab(self):
        return Lab(tests=self.cases, observe=self.observe)

    def original(self, name, files, expected=None):
        self.stage = "original"
        if project(name) == "CogniX":
            f, t = repo_suite(name, files)
            result = self.cases(f, t)
            if expected is not None:
                check(
                    result == {k: v["result"] for k, v in expected.items()},
                    "unexpected native status",
                )
        else:
            f = bundled(name, files)
            reference = run_all(name, files)
            if expected is not None:
                check(expected == reference, "different library results")
            j = {k: same_cell(body, {"value": reference[k]}) for k, body in suites(name).items()}
            self.compare(f, "suites", dict.fromkeys(j, "pass"), j)
            self.counters["original.callbacks"] += sum(r["n"] for r in reference.values())

    def calibration(self):
        for k in ALL:
            for label, files in (
                ("base", get(k).base),
                ("control", paired(k, False)),
                ("fault", paired(k, True)),
            ):
                self.key = k + "-" + label
                self.stage = "calibration"
                judge(k, files, self.cases)
                self.original(k, files)
        return self.report()

    def run(self):
        rows = records()
        blocks = json.loads(GRADES.read_bytes())["blocks"]
        compatibility = json.loads(COMPAT.read_bytes())
        inspected = set()
        for trial, r, g in zip(schedule(), rows, blocks, strict=True):
            self.key = trial.key
            self.stage = "live"
            versions = replay(trial, r, self.lab)
            if not r["arms"]:
                continue
            self.stage = "sibling"
            check(
                digest(counterfactual(r, trial, self.lab())) == digest(g["opposite"]),
                "counterfactual differs",
            )
            for arm, files in versions.items():
                if arm == "candidate":
                    continue
                key = revision(files)
                if key in inspected:
                    continue
                inspected.add(key)
                self.stage = "grading"
                check(judge(trial.name, files, self.cases) == g[arm], "QuickJS grade drift")
                self.original(trial.name, files, compatibility["versions"][key]["suites"])
            if trial.index % 10 == 0:
                print(
                    trial.index,
                    "checked",
                    len(inspected),
                    "versions",
                    len(self.different),
                    "differences",
                    flush=True,
                )
        check(inspected == set(compatibility["versions"]), "missing versions")
        return self.report()

    def report(self):
        return {"counts": dict(self.counters), "differences": self.different}


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--calibrate", action="store_true")
    p.add_argument("--create", action="store_true")
    args = p.parse_args()
    with browser() as (version, v8):
        lab = Engines(v8)
        if args.calibrate:
            print("calibration", version, lab.calibration())
            return
        result = lab.run()
    payload = {"worker": text_hash(WORKER), "receipts": text_hash(RECEIPTS), **result}
    if args.create:
        write_json(FILE, {"chrome": version, **payload})
    old = json.loads(FILE.read_bytes())
    print(
        "browsers", old.pop("chrome"), version, payload["counts"], "differences", len(lab.different)
    )
    check(old == payload, "different engine findings")


if __name__ == "__main__":
    main()
