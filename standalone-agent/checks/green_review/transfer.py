"""Reuse experiments on other changes to the same task, never reusing the verdict."""

from __future__ import annotations
import argparse
from concurrent.futures import ThreadPoolExecutor
from collections import Counter
from engineering.runner import Data
from engineering.workspace import revision
from checks.engineering.ledger import check, text_hash
from checks.responsibility.ledger import RECEIPTS, records
from checks.responsibility.corpus import get
from checks.responsibility.grading import costs
from responsibility.lab import Lab
from .compatibility import publish_or_check
from .source import HERE
from .independent import reconstruct

FILE = HERE / "transfer.json"


def programs(row: Data) -> list[Data]:
    out = []
    for turn in row["arms"]["discover"]["investigations"]:
        for item, result in zip(turn["experiments"], turn["results"], strict=True):
            if result["status"] in ("clear", "witness"):
                out.append({"item": item, "source_status": result["status"]})
    return out


def origin(row: Data) -> Data:
    return {
        "source": row["trial"]["key"],
        "panel": row["trial"]["panel"],
        "version": row["initial"],
        "programs": programs(row),
        "price": costs([a for a in row["calls"] if a["purpose"] in ("design", "refine")]),
    }


def select(rows: list[Data], fresh_only: bool) -> tuple[Data, dict]:
    # First by chronology regardless of whether the portfolio is empty and
    # regardless of the verdict. No score, alert flag or sibling label enters selection.
    first = {}
    forms = {}
    for r in rows:
        t = r["trial"]
        if not r["arms"]:
            continue
        key = t["name"]
        if t["wave"] == 1:
            if key not in first and (not fresh_only or t["panel"] == "fresh"):
                first[key] = origin(r)
        elif key in first and first[key]["version"] != r["initial"]:
            cohort = (key, r["initial"])
            forms.setdefault(cohort, []).append(r)
    return first, forms


def translated(item) -> Data:
    src, receivers = item
    row = receivers[0]
    name = row["trial"]["name"]
    target = reconstruct(row)["initial"]
    check(revision(target) != src["version"], "repeated initial bytes")
    c = get(name).change(target)
    lab = Lab()
    asked = [p["item"] for p in src["programs"]]
    outcomes = lab.study(c, asked[:3]) + lab.study(c, asked[3:])
    clear_hits = []
    red_hits = []
    for i, (old, obs) in enumerate(zip(src["programs"], outcomes, strict=True)):
        check(obs["binding"] == row["binding"], "wrong transfer scope")
        if obs["status"] == "witness":
            (clear_hits if old["source_status"] == "clear" else red_hits).append(i)
    return {
        "from": src["source"],
        "name": name,
        "version": row["initial"],
        "to": [r["trial"]["key"] for r in receivers],
        "observed": outcomes,
        "cells": lab.cost["cells"],
        "clear_hits": clear_hits,
        "red_hits": red_hits,
        "alert": bool(clear_hits or red_hits),
    }


def compare(rows: list[Data], fresh_only: bool, workers: int = 4) -> Data:
    first, forms = select(rows, fresh_only)
    with ThreadPoolExecutor(workers) as pool:
        targets = list(pool.map(translated, ((first[name], rs) for (name, _), rs in forms.items())))
    return {"sources": first, "targets": targets}


def summary(group: Data, data: list[Data]) -> Data:
    entries = {s["key"]: s for s in data}
    counts = Counter()
    for ref in group["targets"]:
        trials = [entries[k] for k in ref["to"] if k in entries]
        if not trials:
            continue
        first = trials[0]
        bad = first["arms"]["public"]["bad"]
        same = first["arms"]["discover"]["alert"]
        nfire = sum(t["arms"]["discover"]["alert"] for t in trials)
        check(all(t["arms"]["public"]["bad"] == bad for t in trials), "ambiguous target")
        counts.update(
            n=1,
            bad=bad,
            good=1 - bad,
            cells=ref["cells"],
            runs=len(trials),
            new_designs=nfire,
            all_fresh_trigger=int(nfire == len(trials)),
            some_fresh_trigger=int(nfire > 0),
            reused_detected=int(ref["alert"] and bad),
            reused_false=int(ref["alert"] and not bad),
            from_clear=int(bool(ref["clear_hits"]) and bad),
            from_witness=int(bool(ref["red_hits"]) and bad),
            direct_detected=int(same and bad),
            direct_false=int(same and not bad),
            fixed_detected=first["arms"]["fixed"]["detected"],
        )
    return dict(counts)


def run(rows: list[Data]) -> Data:
    return {
        "receipts": text_hash(RECEIPTS),
        "first": compare(rows, False),
        "generated": compare(rows, True),
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    args = p.parse_args()
    out = run(records())
    publish_or_check(FILE, out, args.create)
    for k in ("first", "generated"):
        print(k, len(out[k]["sources"]), len(out[k]["targets"]))
