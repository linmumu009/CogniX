"""Score only after the entire archive has closed. No grades feed back into a decision."""

from __future__ import annotations

from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor

from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from discovery.record import digest, encode
from premise_agent.bench import batch, compare, MODULE
from . import campaign, downstream, ledger
from .tasks import HERE, PORTS, build

REPORT = HERE / "outcomes.json"
CROSS = HERE / "engines.json"
SUMMARY = HERE / "summary.json"


def usage(calls):
    calls = list(calls)
    return {
        "calls": len(calls),
        "tokens": sum(c["reply"].get("total_tokens", 0) for c in calls),
        "missing": sum("total_tokens" not in c["reply"] for c in calls),
        "input": sum(c["reply"].get("input_tokens", 0) for c in calls),
        "output": sum(c["reply"].get("output_tokens", 0) for c in calls),
        "errors": sum("plan" not in c["reply"] for c in calls),
        "us": sum(c["us"] for c in calls),
    }


def cost(row, k):
    ids = set()
    cells = 0
    checks = 0
    if k != "public":
        first = row["review"][k]
        cells += first["cells"]
        checks += len(first["measurements"])
        if first["consulted"]:
            ids.add(row["uses"]["proposal"])
        if k in row["paths"]:
            path = row["paths"][k]
            cells += path["cells"]
            if k + ".repair" in row["uses"]:
                ids.add(row["uses"][k + ".repair"])
            if "follow" in path["steps"]:
                after = path["steps"]["follow"][k]
                checks += len(after["measurements"])
                if after["consulted"]:
                    ids.add(row["uses"][k + ".follow"])
    return {"cells": cells, "probes": checks, **usage([row["calls"][j] for j in sorted(ids)])}


def novel(row):
    out = set()

    def mark(group):
        for review in group.values():
            out.update(encode(r["input"]) for r in review["measurements"])

    mark(row["review"])
    for path in row["paths"].values():
        mark(path["steps"].get("follow", {}))
    return out


def grade(args, engine=None):
    t, r, qualified = args
    versions = campaign.replay(t, r, engine)
    if not r["paths"]:
        return {"screened": True}
    points = downstream.inputs(t.task)
    port = PORTS[t.task]
    refs = batch(build(port.package, port.legacy), points, engine, "hidden.vendor")
    check(
        digest(points) == qualified["population"] and digest(refs) == qualified["reference"],
        "changed vendor",
    )
    trials = novel(r)
    overlap = [i for i, p in enumerate(points) if encode(p) in trials]
    grades = {}
    for k, code in versions.items():
        out = batch({MODULE: code}, points, engine, "hidden.delivery")
        states = [compare(a, b) for a, b in zip(refs, out, strict=True)]
        errors = [i for i, s in enumerate(states) if s != "same"]
        grades[k] = {
            "digest": digest(out),
            "failures": errors,
            "unknown": states.count("unknown"),
            "independent": [j for j in errors if j not in overlap],
        }
    choices = {}
    start = grades["start"]
    for k in ("public", "fixed", "joint"):
        role = "keep" if k == "public" else r["paths"][k]["release"]
        version = {"keep": "start", "replace": k, "hold": None}[role]
        held = version is None
        verdict = "hold" if held else ("miss" if grades[version]["failures"] else "good")
        outside = "hold" if held else ("miss" if grades[version]["independent"] else "good")
        veto = bool(k != "public" and r["review"][k]["proof"])
        choices[k] = {
            "outcome": verdict,
            "version": version,
            "outside": outside,
            "action": role,
            "veto": int(veto),
            "veto_on_clean": int(veto and not start["failures"]),
            "saved": int(bool(start["failures"]) and verdict == "good"),
            "regressed": int(not start["failures"] and verdict != "good"),
            **cost(r, k),
        }
    return {"screened": False, "overlap": overlap, "versions": grades, "paths": choices}


def summarize(rows, results):
    groups = defaultdict(lambda: defaultdict(Counter))
    diagnostic = defaultdict(lambda: defaultdict(Counter))
    totals = Counter()
    for r in rows:
        t = r["trial"]
        g = results[t["key"]]
        totals["attempts"] += 1
        if g["screened"]:
            totals["screened"] += 1
            continue
        totals["green"] += 1
        totals["overlap"] += len(g["overlap"])
        totals["hidden"] += downstream.SIZE
        totals["initial_bad"] += bool(g["versions"]["start"]["failures"])
        totals["unknown"] += sum(v["unknown"] for v in g["versions"].values())
        for cohort in (
            "all",
            "live" if t["origin"] == "live" else "controlled",
            t["origin"]
            if t["origin"] != "live"
            else ("live-core" if t["task"] in downstream.PAIRS else "live-extra"),
        ):
            for k, a in g["paths"].items():
                dest = groups[cohort][k]
                dest.update({s: v for s, v in a.items() if type(v) == int})
                dest.update(["green", a["outcome"], a["action"], "outside_" + a["outside"]])
            for k, v in r["review"].items():
                dest = diagnostic[cohort][k]
                bad = bool(g["versions"]["start"]["failures"])
                found = bool(v["proof"])
                dest.update(
                    n=1,
                    bad=int(bad),
                    caught=int(bad and found),
                    veto=int(found),
                    sample_clean_veto=int(found and not bad),
                    consulted=int(v["consulted"]),
                    probes=len(v["measurements"]),
                    unknown=sum(z["state"] == "unknown" for z in v["measurements"]),
                )
    return {
        "archive": text_hash(ledger.RECEIPTS),
        "results": digest(results),
        "totals": totals,
        "physical": {
            k: usage(c for r in rows for c in r["calls"] if k == "all" or c["purpose"] == k)
            for k in ("port", "probe", "repair", "follow", "all")
        },
        "delivery": groups,
        "detection": diagnostic,
    }


def run(create=False, engine=None, tables=False):
    rows = ledger.records()
    if tables:
        from decision_agent.model import parse_json

        results = parse_json(REPORT.read_text("utf8"))
    else:
        corpus = downstream.qualification()
        args = [(t, r, corpus[t.task]) for t, r in zip(campaign.schedule(), rows, strict=True)]
        if engine:
            grades = [grade(a, engine) for a in args]
        else:
            with ThreadPoolExecutor(4) as pool:
                grades = list(pool.map(grade, args))
        results = {r["trial"]["key"]: g for r, g in zip(rows, grades, strict=True)}
        publish_or_check(REPORT, results, create and not engine)
    report = summarize(rows, results)
    publish_or_check(SUMMARY, report, create and not engine and not tables)
    if engine:
        publish_or_check(CROSS, {"report": digest(report), **engine.report()}, create)
        check(not engine.different, "cross-engine disagreement")
    print(report["totals"], report["physical"]["all"])
    for k, result in report["delivery"]["all"].items():
        print(k, dict(result))
