"""Factor initial discovery and follow-up apart. A policy can only use its own evidence."""

from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor

from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.premises import grading as original, downstream, tasks
from decision_agent.model import parse_json
from discovery.record import digest, encode
from premise_agent.bench import batch, compare, MODULE
from . import campaign, ledger

HERE = ledger.HERE
REPORT = HERE / "matched.json"
CROSS = HERE / "matched_engines.json"


def decide(arm, last):
    if arm["reason"] == "keep":
        return "keep"
    if arm["reason"] != "eligible" or arm["steps"]["follow"][last]["proof"]:
        return "hold"
    return "replace"


def expense(a, r, k, end):
    start = a["review"][k]
    work = r["arms"][k]
    amount = start["cells"] + work["cells"]
    probes = len(start["measurements"])
    bill = []
    if start["consulted"]:
        bill.append(a["calls"][a["uses"]["proposal"]])
    if k in r["uses"]:
        source, n = r["uses"][k]
        bill.append((r if source == "extra" else a)["calls"][n])
    if work["reason"] == "eligible":
        view = work["steps"]["follow"][end]
        amount += view["cells"]
        probes += len(view["measurements"])
    return {
        "cells": amount,
        "probes": probes,
        "consulted": int(start["consulted"]),
        **original.usage(bill),
    }


def grade(args, engine=None):
    a, r, previous = args
    k = a["trial"]["key"]
    codes = campaign.replay(a, r, engine)
    if not codes:
        check(previous["screened"], "entrance changed")
        return k, {}
    task = a["trial"]["task"]
    t = tasks.PORTS[task]
    used = original.novel(a)
    for v in r["arms"].values():
        for f in v["steps"].get("follow", {}).values():
            used.update(encode(x["input"]) for x in f["measurements"])
    points = downstream.inputs(task)
    excluded = [i for i, p in enumerate(points) if encode(p) in used]
    refs = batch(tasks.build(t.package, t.legacy), points, engine, "matched.vendor")
    check(digest(refs) == downstream.qualification()[task]["reference"], "changed vendor")
    versions = {}
    cache = {}
    for arm, code in codes.items():
        rid = digest(code)
        if rid not in cache:
            values = batch({MODULE: code}, points, engine, "matched.delivery")
            states = [compare(want, got) for want, got in zip(refs, values, strict=True)]
            failures = [i for i, x in enumerate(states) if x != "same"]
            cache[rid] = {
                "code": rid,
                "readings": digest(values),
                "errors": failures,
                "unknown": states.count("unknown"),
                "independent": list(sorted(set(failures) - set(excluded))),
            }
        versions[arm] = cache[rid]
        if arm in previous["versions"]:
            check(
                versions[arm]["readings"] == previous["versions"][arm]["digest"],
                "different primary grade",
            )
    overview = {}
    for first in campaign.SEARCH + ("select", "reverse"):
        source = first
        if first in ("select", "reverse"):
            source = r["gate"]["mode"]
            if first == "reverse":
                source = "local" if source == "joint" else "joint"
        for end in campaign.RECHECK:
            arm = r["arms"][source]
            outcome = decide(arm, end)
            version = {"keep": "start", "hold": None, "replace": source}[outcome]

            def assessed(key):
                if version is None:
                    return "hold"
                return "miss" if versions[version][key] else "good"

            state = assessed("errors")
            overview[first + "." + end] = {
                "source": source,
                "action": outcome,
                "state": state,
                "outside": assessed("independent"),
                "veto_on_clean": int(outcome != "keep" and not versions["start"]["errors"]),
                "saved": int(state == "good" and bool(versions["start"]["errors"])),
                **expense(a, r, source, end),
            }
    check(
        overview["fixed.fixed"]["state"] == previous["paths"]["fixed"]["outcome"],
        "lost fixed comparison",
    )
    return k, {"arms": overview, "versions": versions, "excluded": excluded, "gate": r["gate"]}


def summarize(aa, bb, results):
    groups = defaultdict(lambda: defaultdict(Counter))
    for a in aa:
        d = results[a["trial"]["key"]]
        if not d:
            continue
        for name in ("all", "live" if a["trial"]["origin"] == "live" else "controlled"):
            for arm, p in d["arms"].items():
                c = groups[name][arm]
                c.update(["green", p["state"], p["action"], "outside_" + p["outside"]])
                c.update({k: v for k, v in p.items() if type(v) == int})
    units = [x for r in bb for x in r["calls"]]
    return {
        "groups": groups,
        "added": original.usage(units),
        "combined": original.usage([x for a in aa for x in a["calls"]] + units),
    }


def run(create=False, engine=None, tables=False):
    aa, bb = ledger.records()
    before = parse_json(original.REPORT.read_text("utf8"))
    items = [(a, b, before[a["trial"]["key"]]) for a, b in zip(aa, bb, strict=True)]
    if tables:
        check(not create and not engine, "read-only tables")
        results = parse_json(REPORT.read_text("utf8"))["detail"]
    elif engine:
        results = dict(grade(x, engine) for x in items)
    else:
        with ThreadPoolExecutor(4) as pool:
            results = dict(pool.map(grade, items))
    data = {
        "archive": text_hash(ledger.RECEIPTS),
        "first": text_hash(original.REPORT),
        "detail": results,
        **summarize(aa, bb, results),
    }
    publish_or_check(REPORT, data, create and not engine)
    if engine:
        publish_or_check(CROSS, {"report": digest(data), **engine.report()}, create)
        check(not engine.different, "cross-engine disagreement")
    print(data["added"], data["combined"])
    for name, p in sorted(data["groups"]["all"].items()):
        print(name, *[p[n] for n in ("good", "miss", "hold", "calls", "tokens")])


if __name__ == "__main__":
    run()
