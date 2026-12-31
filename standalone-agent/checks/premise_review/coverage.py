"""Measure every A/B program on the same within-task union, including both extra baselines."""

from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from itertools import combinations

from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.premise_callers.evaluation import population
from checks.premise_grid.grading import classify
from checks.premise_paths import ledger, grading
from checks.premises import campaign, downstream
from decision_agent.model import parse_json
from discovery.record import digest, encode
from engineering.workspace import revision
from premise_agent.bench import MODULE, batch, compare
from premise_agent.domain import accepts, edit, walk
from premise_agent.propose import apply
from premise_agent.search import pool
from premise_feedback import candidates
from premise_interaction import interventions
from . import evidence, fold
from .history import HERE

FILE = HERE / "coverage.json"
CROSS = HERE / "coverage_engines.json"


def two_swaps(job):
    """Combine two legal scalar exchanges from the same anchor without using any results."""
    changes = defaultdict(list)
    anchors = [dict(walk(x)) for x in job.points()]
    for i, path, x, kind in pool(job):
        if kind != "swap":
            continue
        value = dict(walk(x))[path]
        if not any(isinstance(q, (list, dict)) for q in (anchors[i][path], value)):
            changes[i].append((path, value, x))
    seen = set(map(encode, job.points()))
    for opts in changes.values():
        for (path, _, x), (other, v, _) in combinations(opts, 2):
            if path != other:
                z = edit(x, other, v)
                key = encode(z)
                if key not in seen and accepts(job.spec, z):
                    seen.add(key)
                    yield z


def program_map(a, b, grade):
    """The primary arms are reused. Additional programs must match the graded source bytes."""
    check(b["prior"] == digest(a) and a["trial"] == b["trial"], "different origin")
    sources = evidence.editions(a)
    check(set(sources) <= set(grade["versions"]), "missing primary edition")
    for name, sg in grade["versions"].items():
        if name != "start":
            where, n = b["uses"][name]
            check(where in ("extra", "primary"), "unknown repair ledger")
            call = (a if where == "primary" else b)["calls"][n]
            check(call["purpose"] == "repair", "not a repair")
            src, reason = apply(sources["start"], call["reply"])
            arm = b["arms"][name]
            check(
                src and reason == arm["attempt"] and revision({MODULE: src}) == arm["revision"],
                "unbound change",
            )
            check(sources.get(name, src) == src, "source mismatch")
            sources[name] = src
        check(sg["code"] == digest(sources[name]), "ungraded bytes")
    return sources


def universe(task, job, rows):
    used = {encode(x): x for x in job.points()}
    follow = {}
    for a, b, _ in rows:
        probes = list(a["review"].values())
        for p in (*a["paths"].values(), *b["arms"].values()):
            for view in p["steps"].get("follow", {}).values():
                probes.append(view)
                for z in view["selected"]:
                    for _, v in evidence.subedits(job, z):
                        follow[encode(v)] = v
        for view in probes:
            for rec in view["measurements"]:
                used[encode(rec["input"])] = rec["input"]
    levels = {
        "public": job.points(),
        "reserved": downstream.inputs(task),
        "measured": list(used.values()),
        "audit": evidence.read()[task]["inputs"],
        "subsets": list(follow.values()),
        "upstream": [c["input"] for c in population()[task] if c["inside"]],
        "old_char": [p["input"] for p in candidates(job, novel=False)],
        **{k: [p["input"] for p in opts] for k, opts in interventions(job).items()},
        "manual": fold.four() + fold.levels() if task == "fold" else [],
        "two_swaps": list(two_swaps(job)),
    }
    unique = {encode(x): x for values in levels.values() for x in values}
    order = sorted(unique)
    positions = {k: i for i, k in enumerate(order)}
    points = [unique[k] for k in order]
    check(all(accepts(job.spec, x) for x in points), "expanded authority")
    idx = {k: [positions[encode(x)] for x in xs] for k, xs in levels.items()}
    return points, idx


def measure(args, engine=None):
    task, rows = args
    if engine:
        engine.key = task
    bench = campaign.bench_for(task, engine)
    bench.check()
    versions, programs = {}, {}
    for a, b, g in rows:
        k = a["trial"]["key"]
        sources = program_map(a, b, g)
        versions[k] = {}
        for name, code in sources.items():
            rid = revision({MODULE: code})
            versions[k][name] = rid
            programs[rid] = code
    points, idx = universe(task, bench.job, rows)
    ref = batch(bench.spec_runner, points, engine, "union.reference")
    check(
        [ref[i] for i in idx["public"]]
        == [{"value": {"output": x["output"]}} for x in bench.job.calls],
        "public records",
    )
    check(
        digest([ref[i] for i in idx["reserved"]]) == downstream.qualification()[task]["reference"],
        "reserved reference",
    )
    observations = {}
    for rid, code in sorted(programs.items()):
        outputs = batch({MODULE: code}, points, engine, "union.candidate")
        states = [compare(x, y) for x, y in zip(ref, outputs, strict=True)]
        check(
            "unknown" not in states and all(states[i] == "same" for i in idx["public"]),
            "invalid reading",
        )
        observations[rid] = dict(
            outputs=digest(outputs),
            reserved=digest([outputs[i] for i in idx["reserved"]]),
            errors=[i for i, x in enumerate(states) if x == "different"],
            unknown=[],
        )
    for a, b, g in rows:
        k = a["trial"]["key"]
        for tag, rid in versions[k].items():
            check(
                observations[rid]["reserved"] == g["versions"][tag]["readings"],
                "historical grade mismatch",
            )
    new = set(idx["two_swaps"]).difference(*(v for k, v in idx.items() if k != "two_swaps"))
    for rec in observations.values():
        rec["outside"] = sorted(set(rec["errors"]) - set(idx["measured"]) - set(idx["manual"]))
    return dict(
        size=len(points),
        order=digest(points),
        groups=digest(idx),
        reference=digest(ref),
        counts={k: len(set(v)) for k, v in idx.items()},
        new=sorted(new),
        versions=versions,
        observations=observations,
    )


def findings(work, results):
    changed = defaultdict(list)
    table = defaultdict(Counter)
    originals = set()
    edits = set()
    repairs = Counter()
    events = {}
    counts = Counter()
    for task, rows in work:
        r = results[task]
        obs = r["observations"]
        counts.update(
            tasks=1,
            inputs=r["size"],
            new=len(r["new"]),
            programs=len(obs),
            cells=(len(obs) + 1) * r["size"],
        )
        for a, b, g in rows:
            k = a["trial"]["key"]
            versions = r["versions"][k]
            previous = obs[versions["start"]]
            originals.add(versions["start"])
            for tag, rid in versions.items():
                if tag == "start":
                    continue
                edits.add(rid)
                states = classify(previous, obs[rid])
                repairs.update(attempts=1, **{s: int(bool(xs)) for s, xs in states.items()})
                if obs[rid]["errors"]:
                    events.setdefault(k, {})[tag] = states
            for name, arm in g["arms"].items():
                version = {"hold": None, "keep": "start", "replace": arm["source"]}[arm["action"]]
                cells = None if version is None else obs[versions[version]]

                def outcome(part):
                    return "hold" if cells is None else "miss" if cells[part] else "good"

                state = outcome("errors")
                check(arm["state"] != "miss" or state == "miss", "erased failure")
                if state != arm["state"]:
                    changed[name].append(k)
                table[name].update([state, "outside_" + outcome("outside")])
                table[name].update(calls=arm["calls"], tokens=arm["tokens"])
    counts.update(originals=len(originals), edits=len(edits))
    return dict(counts=counts, repairs=repairs, failed_edits=events, changed=changed, totals=table)


def run(create=False, engine=None, tables=False):
    aa, bb = ledger.records()
    by_task = defaultdict(list)
    matched = parse_json(grading.REPORT.read_text("utf8"))
    check(matched["archive"] == text_hash(ledger.RECEIPTS), "other receipt log")
    for a, b in zip(aa, bb, strict=True):
        if a["paths"]:
            t = a["trial"]
            by_task[t["task"]].append((a, b, matched["detail"][t["key"]]))
    work = sorted(by_task.items())
    if tables:
        check(not create and not engine, "read only")
        results = parse_json(FILE.read_text("utf8"))["results"]
    else:
        if engine:
            values = [measure(args, engine) for args in work]
        else:
            with ThreadPoolExecutor(4) as pool:
                values = list(pool.map(measure, work))
        results = dict(zip([k for k, _ in work], values, strict=True))
    summary = findings(work, results)
    report = dict(archive=text_hash(grading.REPORT), results=results, summary=summary)
    publish_or_check(FILE, report, create and not engine)
    if engine:
        check(
            sum(engine.report()["counts"].values()) == summary["counts"]["cells"], "cost mismatch"
        )
        publish_or_check(CROSS, {"report": digest(report), **engine.report()}, create)
        check(not engine.different, "cross-engine disagreement")
    print("cohorts", dict(summary["counts"]), "repairs", dict(summary["repairs"]))
    for k, stats in sorted(summary["totals"].items()):
        if k.endswith(".local"):
            print(k, dict(stats), summary["changed"].get(k, []))


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    p.add_argument("--cross", action="store_true")
    a = p.parse_args()
    if a.cross:
        from checks.engineering_v8 import browser
        from checks.green_review.engines import Engines

        with browser() as (_, v8):
            run(a.create, Engines(v8))
    else:
        run(a.create)
