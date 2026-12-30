"""Hold every proposed experiment fixed and change only the local search order."""

from __future__ import annotations
import argparse
from concurrent.futures import ThreadPoolExecutor
from checks.engineering.ledger import check, text_hash
from checks.responsibility.ledger import RECEIPTS, records
from checks.responsibility.grading import judge
from checks.responsibility.corpus import get
from discovery.record import digest
from engineering.runner import Data
from engineering.workspace import revision
from responsibility.agent import Agent
from responsibility.lab import Lab
from responsibility.localize import hunks
from .source import HERE
from .compatibility import publish_or_check
from .independent import reconstruct, backed_out
from .transfer import programs

FILE = HERE / "local.json"


def order(c):
    def price(h):
        i, j = h["current"]
        a, b = h["base"]
        return j - i + b - a, h["name"], i

    full = hunks(c.base, c.current)
    return sorted(range(len(full)), key=lambda i: price(full[i]))


def compare(row: Data, arm: str) -> Data:
    t = row["trial"]
    r = row["arms"][arm]
    check(r["alert"] and arm in ("fixed", "discover"), "not a local intervention")
    spec = get(t["name"])
    files = reconstruct(row)
    initial = files["initial"]
    c = spec.change(initial)
    trace = r["localization"]
    parts = hunks(c.base, c.current)
    check(parts == trace["hunks"], "different hunk map")

    def block(*args):
        raise AssertionError("no model in local ablation")

    def test(indices):
        lab = Lab()
        agent = Agent(c, arm, block, lab, fixed=spec.fixed if arm == "fixed" else None)
        if arm == "discover":
            agent.guards = [p["item"] for p in programs(row)]
        record = {"tried": [], "cost": lab.cost}
        for i in indices:
            candidate = backed_out(c.base, initial, parts[i])
            if candidate == c.base:
                continue
            record["tried"].append(i)
            if agent.check_repair(candidate, {"kind": "revert", "hunk": parts[i]}):
                record["result"] = judge(t["name"], candidate)
                break
            if len(record["tried"]) >= 4:
                break
        record["attempts"] = agent.attempts
        return record

    cheap = order(c)
    deployed = sorted(cheap, key=lambda i: i != trace.get("priority"))
    actual = test(deployed)
    baseline = test(cheap) if cheap != deployed else actual
    edits = [x for x in r["attempts"] if x["kind"] == "revert"]
    check(digest(edits) == digest(actual["attempts"]), "intervention mismatch")
    check(("result" in actual) == (r["outcome"] == "revert"), "local outcome mismatch")
    if "result" in actual:
        check(actual["result"]["revision"] == revision(files[arm]), "local exit mismatch")

    def compact(rec):
        return {k: v for k, v in rec.items() if k != "attempts"}

    # Count only the explicit measurements in diagnose(), including both endpoints.
    n = (2 + len(trace["steps"])) if "steps" in trace else 0
    return {
        "key": t["key"],
        "name": t["name"],
        "arm": arm,
        "status": trace["status"],
        "changed_order": cheap != deployed,
        "withdrawn": "withdrawn" in trace,
        "locating": n * (4 if arm == "discover" else 1),
        "deployed": compact(actual),
        "size_first": compact(baseline),
    }


def run(rows: list[Data], workers: int = 4) -> Data:
    jobs = [
        (r, arm)
        for r in rows
        if r["arms"]
        for arm in ("fixed", "discover")
        if r["arms"][arm]["alert"]
    ]
    with ThreadPoolExecutor(workers) as pool:
        tests = list(pool.map(lambda p: compare(*p), jobs))
    return {"receipts": text_hash(RECEIPTS), "tests": tests}


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    args = p.parse_args()
    out = run(records())
    publish_or_check(FILE, out, args.create)
    print(len(out["tests"]), "searches")
