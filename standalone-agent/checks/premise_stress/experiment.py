"""Would the original (already frozen) experiments have caught nearby alternative edits?"""

from __future__ import annotations

from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor

from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.premises import tasks, grading, downstream, ledger
from checks.premise_review.evidence import editions, starts
from decision_agent.model import parse_json
from discovery.record import encode, digest
from premise_agent.bench import batch, compare, legal_result, MODULE
from . import mutate

HERE = mutate.HERE
FILE = HERE / "stress.json"
CROSS = HERE / "stress_engines.json"
POLICIES = ("fixed", "local", "joint")


def templates(rows, grades):
    """All eligible parents. Never select or discard a mutant using its hidden effect."""
    inventory = []
    for key, row in starts(rows).items():
        t = row["trial"]
        task = t["task"]
        codes = editions(row)
        job = tasks.get(task)
        source = row["trial"]["origin"]
        if source in ("live", "paired-a"):
            inventory.append(
                (
                    key,
                    task,
                    "draft" if source == "live" else "control",
                    job.legacy,
                    codes["start"],
                    [],
                    row["review"],
                    grades[key]["versions"]["start"]["failures"],
                )
            )
        for policy, path in row["paths"].items():
            if "follow" not in path["steps"]:
                continue
            retained = [r["input"] for r in path["steps"]["retained"]]
            inventory.append(
                (
                    key + "." + policy,
                    task,
                    "repair",
                    codes["start"],
                    codes[policy],
                    retained,
                    path["steps"]["follow"],
                    grades[key]["versions"][policy]["failures"],
                )
            )
    cases = {}
    for key, task, kind, before, after, prior, views, errors in inventory:
        tests = {k: [p["input"] for p in views[k]["selected"]] for k in POLICIES}
        # A failing parent is already objectionable. Do not let it inflate the numerator.
        status = (
            "hidden_fault"
            if errors
            else "probe_fault"
            if any(v["proof"] for v in views.values())
            else "uncertain"
            if any(w["state"] != "same" for v in views.values() for w in v["measurements"])
            else "ready"
        )
        if status == "ready":
            check(all(len(set(map(encode, x))) == 6 for x in tests.values()), "unequal tests")
        cases[key] = {
            "task": task,
            "kind": kind,
            "before": before,
            "after": after,
            "prior": prior,
            "tests": tests,
            "status": status,
        }
    return cases


def population(rows, grades):
    cases = templates(rows, grades)
    active = {k: c for k, c in cases.items() if c["status"] == "ready"}
    jobs = [
        mutate.request(tasks.get(c["task"]).spec, c["before"], c["after"]) for c in active.values()
    ]
    for k, variants in zip(active, mutate.candidates(jobs), strict=True):
        cases[k]["available"] = len(variants)
        cases[k]["variants"] = mutate.sample(variants)
    return cases


def classify(held, probes, old, cut, test_ids):
    """Discovery is scored on independently affected calls only."""
    if "unknown" in held + probes:
        return {"status": "unreadable"}
    damaged = {j for j in cut if held[j] == "different"}
    fresh = sorted(j for j in damaged if old[j] == "same")
    killed = {k: sum(probes[i] == "different" for i in indices) for k, indices in test_ids.items()}
    return {
        "status": "introduced" if fresh else "other" if damaged else "no_independent_failure",
        "new": fresh,
        "affected": len(damaged),
        "exposed": killed,
    }


def experiment(args, engine=None):
    key, c = args
    task = c["task"]
    note = {
        "kind": c["kind"],
        "task": task,
        "before": digest(c["before"]),
        "parent": digest(c["after"]),
        "status": c["status"],
        "available": c.get("available", 0),
    }
    if c["status"] != "ready":
        return key, note
    if engine:
        engine.key = key
    job = tasks.get(task)
    recorded = job.points() + c["prior"]
    tests = {encode(p): p for pts in c["tests"].values() for p in pts}
    points = list(tests.values())
    index = {p: i for i, p in enumerate(tests)}
    ids = {n: [index[encode(p)] for p in pts] for n, pts in c["tests"].items()}
    hidden = downstream.inputs(task)
    used = set(tests).union(map(encode, recorded))
    independent = [i for i, p in enumerate(hidden) if encode(p) not in used]
    check(not set(tests).intersection(map(encode, recorded)), "repeated useful test")
    t = tasks.PORTS[task]
    all_points = recorded + points + hidden
    ref = batch(tasks.build(t.package, t.legacy), all_points, engine, "stress.reference")
    check(all(map(legal_result, ref)), "unusable reference")

    def measure(code, offset, size, stage):
        results = batch({MODULE: code}, all_points[offset : offset + size], engine, stage)
        quality = [compare(a, b) for a, b in zip(ref[offset : offset + size], results, strict=True)]
        return quality, digest(results)

    baseline, clean = measure(c["after"], 0, len(all_points), "stress.parent")
    check(set(baseline) == {"same"}, "parent is not clean")
    if c["kind"] == "repair":
        old, original = measure(
            c["before"], len(recorded) + len(points), len(hidden), "stress.before"
        )
        check("unknown" not in old, "inconclusive source version")
    else:
        old = ["same"] * len(hidden)
        original = digest(ref[-len(hidden) :])
    outcomes = []
    for variant in c["variants"]:
        src = variant["code"]
        entry = {**{k: v for k, v in variant.items() if k != "code"}, "version": digest(src)}
        prior, entry["retained"] = measure(src, 0, len(recorded), "stress.screen")
        if set(prior) != {"same"}:
            entry["status"] = "unreadable" if "unknown" in prior else "screened"
        else:
            readings, entry["audit"] = measure(
                src, len(recorded), len(points) + len(hidden), "stress.audit"
            )
            entry.update(
                classify(readings[len(points) :], readings[: len(points)], old, independent, ids)
            )
        outcomes.append(entry)
    note.update(
        independent=len(independent),
        suite=digest(all_points),
        ids=ids,
        legacy=original,
        clean=clean,
        variants=outcomes,
    )
    return key, note


def metrics(results):
    counts = defaultdict(Counter)
    unique = defaultdict(set)
    by_site = defaultdict(Counter)
    changes = defaultdict(Counter)
    for rec in results.values():
        role = rec["kind"]
        counts[role].update([rec["status"]])
        unique[role].add(rec["parent"])
        counts[role].update(available=rec["available"])
        for v in rec.get("variants", []):
            state = v["status"]
            counts[role].update(["tested", state])
            if state == "introduced":
                by_site[role].update([v["kind"]])
                for p in POLICIES:
                    if v["exposed"][p]:
                        counts[role].update([p])
                for k in ("fixed", "local"):
                    j = bool(v["exposed"]["joint"]) - bool(v["exposed"][k])
                    changes[role].update([k + ("_win" if j > 0 else "_loss" if j < 0 else "_tie")])
    return {
        k: {
            "counts": c,
            "unique_parents": len(unique[k]),
            "sites": by_site[k],
            "joint_vs": changes[k],
        }
        for k, c in counts.items()
    }


def run(create=False, engine=None, tables=False):
    inputs = {
        "archive": text_hash(ledger.RECEIPTS),
        "grades": text_hash(grading.REPORT),
        "parser": mutate.TYPESCRIPT,
        "generator": text_hash(HERE / "variants.cjs"),
        "cap": mutate.CAP,
    }
    if tables:
        check(not create and engine is None, "read-only check")
        results = parse_json(FILE.read_text("utf8"))["cases"]
    else:
        cases = population(ledger.records(), parse_json(grading.REPORT.read_text("utf8")))
        if engine:
            results = dict(experiment(a, engine) for a in cases.items())
        else:
            with ThreadPoolExecutor(4) as pool:
                results = dict(pool.map(experiment, cases.items()))
    data = {**inputs, "cases": results, "metrics": metrics(results)}
    publish_or_check(FILE, data, create and not engine)
    if engine:
        publish_or_check(CROSS, {"stress": digest(data), **engine.report()}, create)
        check(not engine.different, "unstable mutation results")
    print(encode(data["metrics"]))


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    p.add_argument("--cross", action="store_true")
    p.add_argument("--tables", action="store_true")
    args = p.parse_args()
    if args.cross:
        from checks.engineering_v8 import browser
        from checks.green_review.engines import Engines

        with browser() as (_, v8):
            run(args.create, Engines(v8))
    else:
        run(args.create, tables=args.tables)
