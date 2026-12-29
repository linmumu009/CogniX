"""Exploratory extra tests. Do not rewrite any part of the registered experiment."""

from __future__ import annotations

import argparse
from pathlib import Path

from discovery.record import Data, digest, encode, load
from ..concepts.oracle import require
from ..discovery import release, worlds
from . import far, sequence

HERE = Path(__file__).resolve().parent


def evaluate(tag: str, source: Data, spec: Data) -> list[Data]:
    trials = release.read_rows(tag, "trials")
    replies = release.read_rows(tag, "responses")
    require(
        all(
            digest(r) == source["digests"][k]
            for k, r in (("trials", trials), ("responses", replies))
        ),
        "unmatched archive",
    )
    cursor = 0
    data = []
    for i, (c, trial) in enumerate(
        zip(worlds.courses(spec["seed"], spec["side"]), trials, strict=True)
    ):
        records = replies[cursor : cursor + trial["calls"]]
        cursor += len(records)
        require(digest(c) == trial["material"], "different materials")
        if c["family"] not in worlds.RELATIONS:
            continue
        f = worlds.environment(c["family"], c["symbol"], c["invert"])
        direct = far.inspect(f, trial["runs"][0]["tested"], records)
        row = {"round": tag, "family": c["family"], "raw": direct, "tip": trial["runs"][-1]["tip"]}
        if trial["exact"]:
            row["link"] = sequence.run(spec["seed"], c, f, records, trial, i)
        data.append(row)
    require(cursor == len(replies), "missing calls")
    return data


def totals(rows: list[Data]) -> Data:
    linked = [r["link"] for r in rows if "link" in r]
    summary: Data = {
        "all": len(rows),
        "eligible": len(linked),
        "far_checked": sum(r["raw"]["examined"] for r in rows),
        "far_exact": sum(r["raw"]["exact"] for r in rows),
        "single_candidate": sum(bool(r["raw"]["direct"]) for r in rows),
        "no_direct": sum(not r["raw"]["direct"] and r["raw"]["exact"] for r in rows),
    }
    for p in ("low", "high"):
        for kind in ("stable", "changed"):
            summary[p + "_" + kind] = {
                m: {
                    k: sum(int(x[p][kind + "_" + m][k]) for x in linked)
                    for k in ("cost", "probes", "found", "retired")
                }
                for m in ("active", "passive")
            }
    for mode in ("original", "planned"):
        group = [d["relearn"][mode] for d in linked]
        summary[mode] = {k: sum(int(t[k]) for t in group) for k in ("exact", "study", "total")}
    for mode in ("short", "large"):
        group = [d["relearn"][mode] for d in linked]
        summary[mode] = {
            k: sum(int(t[k]) for t in group) for k in ("verified", "cost", "passive", "study")
        }
        summary[mode]["declined"] = sum(not v["study"] for v in group)
        summary[mode]["losses"] = sum(v["cost"] > v["passive"] for v in group)
    return summary


def run(write: bool = False) -> Data:
    plan = release.validate()
    results = load(release.SUMMARY)
    require(
        results["protocol"] == digest(plan) and results["erratum"] == digest(load(release.ERRATUM)),
        "wrong report",
    )
    rows = []
    for tag in release.ROUNDS:
        rows.extend(evaluate(tag, results["rounds"][tag], plan["rounds"][tag]))
        print("Reviewed", tag, flush=True)
    report = {"original": digest(results), "records": digest(rows), "totals": totals(rows)}
    release.put(HERE / "sequences.jsonl", "".join(encode(r) + "\n" for r in rows), write)
    release.put(HERE / "summary.json", release.pretty(report), write)
    print("Recorded" if write else "Verified", "transfer", digest(report), flush=True)
    return report


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--record", action="store_true")
    args = p.parse_args()
    run(args.record)
