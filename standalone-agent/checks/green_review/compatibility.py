"""Stronger common entry subset, with a second screen on final copies."""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from checks.engineering.ledger import check, write_json, text_hash
from checks.responsibility.ledger import records, RECEIPTS
from decision_agent.model import parse_json
from discovery.record import digest
from engineering.runner import Data
from engineering.workspace import revision
from .source import HERE, SOURCES
from .repository import calibration, evaluate, failures
from .independent import reconstruct, audit

FILE = HERE / "compatibility.json"


def publish_or_check(file, out, create: bool) -> None:
    if create:
        write_json(file, out)
    check(digest(parse_json(file.read_text("utf8"))) == digest(out), "different " + file.name)
    print(file.name, digest(out))


def scan(rows: list[Data], workers: int = 4) -> Data:
    initial = calibration()
    accepted = [name for name, t in initial.items() if not failures(t["fault"])]
    pool = {}
    jobs = {}
    blocks = {}
    for r in rows:
        if not r["arms"]:
            continue
        k = r["trial"]["key"]
        name = r["trial"]["name"]
        refs = {}
        for arm, files in reconstruct(r).items():
            rev = revision(files)
            refs[arm] = rev
            token = (name, rev)
            if token not in pool:
                pool[token] = files
        blocks[k] = refs

    def one(item):
        (name, rev), files = item
        observed = evaluate(name, files)
        old = initial[name]["old"]
        check(
            {k: x["n"] for k, x in old.items()} == {k: x["n"] for k, x in observed.items()},
            "callback mismatch",
        )
        return rev, {"name": name, "suites": observed, "bad": failures(observed)}

    with ThreadPoolExecutor(workers) as ex:
        jobs = dict(ex.map(one, pool.items()))
    check(len(jobs) == len(pool), "duplicate file keys")
    return {
        "receipts": text_hash(RECEIPTS),
        "tests": text_hash(SOURCES),
        "independent": audit(rows),
        "balanced": accepted,
        "calibration": initial,
        "references": blocks,
        "versions": jobs,
    }


def strict(s: Data, report: Data) -> bool:
    if s["panel"] == "fresh":
        return not bool(report["versions"][s["start_revision"]]["bad"])
    return s["name"] in report["balanced"]


def prior_pass(s: Data, arm: str, report: Data) -> bool:
    version = report["references"][s["key"]][arm]
    return not report["versions"][version]["bad"]


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    args = p.parse_args()
    out = scan(records())
    publish_or_check(FILE, out, args.create)
    print("qualifying tasks", out["balanced"], "distinct", len(out["versions"]))
