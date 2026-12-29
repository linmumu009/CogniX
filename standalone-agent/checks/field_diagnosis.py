"""Post-hoc test of deriving the final answer locally from each paid observation.

The inference function receives just the public card, accepted plan and new reading.
Its answer faces the original grader, including fresh files. Never amend retained
results or pass the output off as a response from a native client.
"""

from __future__ import annotations

import argparse
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

from comparison.broker import load
from comparison.domain import fixture
from comparison.episode import Trial, edit, keys
from comparison.native import CLIENTS
from copy_agent.files import Data
from proposal_agent.rules import Experiment, contradiction

from .field_audit import FIELD, Fixed, Row, verify
from .field_stats import cost
from .study_audit import check


def derive(card: Data, experiment: Experiment, actual: list[int]) -> list[Any] | None:
    """Either the offered explanations predict different readings, or abstain."""
    candidates = [
        rule
        for rule in (experiment.first, experiment.other)
        if rule.predict(experiment.probe) == actual
    ]
    if len(candidates) != 1:
        return None
    rule = candidates[0]
    return [contradiction(experiment.forecasts[0], actual), keys(rule), edit(card, rule)]


def diagnose(entry: Row) -> Data:
    case, row = entry
    original = {"id": case["id"], "source": row["arm"], "original_status": row["status"]}
    if not row["readings"]:
        check(not row["verified"], "unmeasured success")
        return {**original, "available": False, "delivered": False}
    check(row["calls"][-1]["reply"].get("kind") == "final", "cannot attribute final call")
    task = fixture(case["seed"], case["family"])
    with TemporaryDirectory(prefix="field-derive-") as tmp:
        trial = Trial(Path(tmp).resolve() / "local", task, case, row["arm"])
        for plan, result in row["history"]:
            check(trial.receive(json.loads(plan)) == result, "unmatched observation")
        if trial.experiment is None:
            raise AssertionError("missing experiment")
        trial.final = derive(task.card, trial.experiment, trial.facts)
        local = trial.finish()
        if row["verified"] and local["verified"]:
            check(local["copy"] == row["copy"], "two accepted repairs disagree")
        return {
            **original,
            "available": True,
            "final": trial.final,
            "delivered": local["verified"],
            "status": local["status"],
            "digest": local["copy"]["digest"] if local["verified"] else None,
            "operations": local["copy"]["operations"] if local["verified"] else 0,
        }


def analysis(cases: Fixed, rows: Fixed, jobs: int) -> Data:
    by_id = {c["id"]: c for c in cases}
    output: Data = {"post_hoc": True, "new_requests": 0, "groups": {}}
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        for arm in ("checked", *CLIENTS):
            original = [r for r in rows if r["arm"] == arm]
            replayed = list(pool.map(diagnose, [(by_id[r["id"]], r) for r in original]))
            kept = []
            omitted = []
            for row in original:
                if row["readings"]:
                    kept.extend(row["calls"][:-1])
                    omitted.append(row["calls"][-1])
                else:
                    kept.extend(row["calls"])
            saved = [
                r["id"] for r in replayed if r["original_status"] != "delivered" and r["delivered"]
            ]
            lost = [
                r["id"]
                for r in replayed
                if r["original_status"] == "delivered" and not r["delivered"]
            ]
            output["groups"][arm] = {
                "cases": len(replayed),
                "observations": len(omitted),
                "original_success": sum(r["verified"] for r in original),
                "derived_success": sum(r["delivered"] for r in replayed),
                "additional": saved,
                "lost": lost,
                "prefix_usage": cost(kept),
                "final_usage": cost(omitted),
                "records": replayed,
            }
    return output


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--jobs", type=int, choices=range(1, 5), default=1)
    args = ap.parse_args()
    _, _, rows = verify()
    cases = load(FIELD / "sealed.json")["tasks"]["cases"]
    data = analysis(cases, rows, args.jobs)
    out = FIELD / "diagnosis.json"
    if args.write:
        with out.open("x", encoding="utf-8", newline="\n") as f:
            json.dump(data, f, indent=2, sort_keys=True, ensure_ascii=False)
            f.write("\n")
    else:
        check(json.loads(out.read_bytes()) == data, "local inference differs")
    for name, g in data["groups"].items():
        print(
            name,
            g["original_success"],
            g["derived_success"],
            g["additional"],
            g["lost"],
            g["prefix_usage"]["tokens"],
            g["final_usage"]["tokens"],
        )


if __name__ == "__main__":
    main()
