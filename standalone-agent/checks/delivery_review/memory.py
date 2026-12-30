"""Exploratory, strictly forward transfer after the first cohort exposed a missed check.

Selection has no arguments for a grade, a paired version or a future response. No change
is applied. Catching a missed failure means an opportunity to investigate, not a repair.
"""

from __future__ import annotations
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.responsibility.grading import costs
from discovery.record import digest
from responsibility.lab import Lab
from . import gates

PRIMARY = gates.HERE / "memory-primary.json"
SECOND = gates.HERE / "memory-second.json"
VM = gates.HERE / "memory-engines.json"


def eligible(row):
    s = row["arms"]["discover"]
    if s["outcome"] != "keep":
        return []
    return [
        p
        for turn in s["investigations"]
        for p, ob in zip(turn["experiments"], turn["results"], strict=True)
        if ob["status"] == "clear"
    ]


def chronological(rows, get):
    """Use only the latest earlier kept source with measured clear probes, excluding repeats."""
    pool = defaultdict(list)
    previous = 0
    for r in rows:
        tr = r["trial"]
        check(tr["index"] > previous, "not chronological")
        previous = tr["index"]
        if not r["arms"]:
            continue
        t = get(tr["name"])
        scope = t.change(t.base).binding()
        source = next(
            (old for old in reversed(pool[scope]) if old["initial"] != r["initial"]), None
        )
        # Choose and bind the donor before inspecting the target's own recommendation.
        yield r, source
        if eligible(r):
            pool[scope].append(r)


def replay(args, later, engine=None):
    target, donor = args
    t = target["trial"]
    k = t["name"]
    if engine:
        engine.stage = "chronological"
        engine.key = t["key"]
    out = {"key": t["key"], "donor": None, "cells": 0, "alert": False, "results": []}
    if not donor:
        return out
    check(
        donor["trial"]["index"] < t["index"] and donor["initial"] != target["initial"],
        "stale intervention",
    )
    ticket = gates.tickets.get if later else gates.corpus.get

    def scope(name):
        item = ticket(name)
        return item.change(item.base).binding()

    check(scope(donor["trial"]["name"]) == scope(k), "foreign responsibility")
    if later:
        lab = gates.runtime.lab(engine)
        c = gates.tickets.get(k).change(gates.second.independent(target)["initial"])
    else:
        lab = engine.lab() if engine else Lab()
        c = gates.corpus.get(k).change(gates.reconstruct(target)["initial"])
    check(c.binding() == target["binding"], "different binding")
    probes = eligible(donor)
    check(1 <= len(probes) <= 4, "invalid source count")
    results = lab.study(c, probes[:3]) + lab.study(c, probes[3:])
    for p, m in zip(probes, results, strict=True):
        check(m["binding"] == target["binding"] and digest(p) == m["probe"], "stale test result")
    out.update(
        donor=donor["trial"]["key"],
        cells=lab.cost["cells"],
        results=results,
        alert=any(z["status"] == "witness" for z in results),
    )
    return out


def directed(r, g):
    # Cross-readings are a diagnostic only. May run backward in time.
    if r["trial"]["start"] == "sample":
        return None
    side = ("witness", "clear") if r["trial"]["start"] == "fault" else ("clear", "witness")
    return any(
        (x["status"], y["status"]) == side
        for turn, other in zip(r["arms"]["discover"]["investigations"], g["opposite"], strict=True)
        for x, y in zip(turn["results"], other, strict=True)
    )


def tally(items):
    all_trials = Counter()
    by_task = defaultdict(list)
    for r in items:
        missing = r["truncated"]
        available = bool(r["donor"])
        hit = r["alert"]
        unknown = r["unmeasured"]
        bad = not r["initial_good"]
        all_trials.update(
            n=1,
            initial_bad=int(bad),
            eligible=int(available),
            eligible_bad=int(available and bad),
            eligible_good=int(available and not bad),
            old_red_bad=int(bad and hit),
            old_red_good=int(not bad and hit),
            cells=r["cells"],
            no_effective=int(unknown),
            missing=int(missing),
            missing_bad=int(missing and bad),
            missing_eligible=int(missing and available),
            missing_eligible_bad=int(missing and bad and available),
            missing_stop_bad=int(missing and hit and bad),
            missing_stop_good=int(missing and hit and not bad),
            missing_cells=r["cells"] if missing else 0,
            missing_tokens=r["design"]["total_tokens"] if missing else 0,
            missed_by_design=int(available and bad and not r["live_alert"]),
            unique_signal=int(hit and bad and not r["live_alert"]),
            introduced_noise=int(hit and not bad and not r["live_alert"]),
            same_pool_new_bad=int(available and bad and r["live_alert"]),
            same_pool_new_good=int(available and not bad and r["live_alert"]),
            no_design_plan=int(r["no_design_plan"]),
            on_fault=int(r["start"] == "fault" and r["separates"]),
            on_control=int(r["start"] == "control" and r["separates"]),
            no_other_alert=int(r["start"] == "control" and r["separates"] and not r["live_alert"]),
        )
        if r["start"] != "sample":
            by_task[r["name"], r["replicate"]].append(r)
    for group in by_task.values():
        check(len(group) == 2, "duplicate or incomplete pair")
        group = {r["start"]: r for r in group}
        check(set(group) == {"fault", "control"}, "missing member")
        a = group["fault"]["separates"]
        b = group["control"]["separates"]
        all_trials[
            "both" if a and b else "fault_only" if a else "control_only" if b else "neither"
        ] += 1
    return dict(all_trials)


def run(later=False, create=False, engine=None):
    joined = gates.cohorts(later)
    rows = [r for r, _ in joined]
    get = gates.tickets.get if later else gates.corpus.get
    schedule = list(chronological(rows, get))
    if engine:
        values = [replay(x, later, engine) for x in schedule]
    else:
        with ThreadPoolExecutor(4) as pool:
            values = list(pool.map(lambda args: replay(args, later), schedule))
    for item, (r, g) in zip(values, joined, strict=True):
        tr = r["trial"]
        a = r["arms"]["discover"]
        calls = [c for c in r["calls"] if c["purpose"] == "design"]
        check(len(calls) == 1 and tr["key"] == item["key"], "unrecognized target")
        check(
            any(x["status"] == "witness" for turn in a["investigations"] for x in turn["results"])
            == a["alert"],
            "alarm mismatch",
        )
        item.update(
            name=tr["name"],
            panel=tr["panel"],
            start=tr["start"],
            initial_good=g["initial"]["pass"],
            replicate=1 if later else tr["wave"],
            design=costs(calls),
            no_design_plan="plan" not in calls[0]["reply"],
            truncated=calls[0]["reply"].get("error") == "length",
            unmeasured=not gates.admitted(r),
            live_alert=a["alert"],
            separates=directed(r, g),
        )
    totals = {
        p: tally([r for r in values if r["panel"] == p])
        for p in sorted({r["panel"] for r in values})
    }
    data = {
        "grades": text_hash((gates.second if later else gates.original).GRADES),
        "summary": totals,
        "records": values,
    }
    publish_or_check(SECOND if later else PRIMARY, data, create)
    for p, s in totals.items():
        print(p, s)
    return data


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("--create", action="store_true")
    cli.add_argument("--later", action="store_true")
    cli.add_argument("--browser", action="store_true")
    flags = cli.parse_args()
    if flags.browser:
        from checks.engineering_v8 import browser
        from checks.green_review.engines import Engines

        with browser() as (version, v8):
            engine = Engines(v8)
            for later in (False, True):
                run(later, engine=engine)
            print("browser", version, engine.report()["counts"], len(engine.different))
            publish_or_check(
                VM,
                {"first": text_hash(PRIMARY), "second": text_hash(SECOND), **engine.report()},
                flags.create,
            )
    else:
        run(flags.later, flags.create)
