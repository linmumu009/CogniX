"""Retrospective factorial check on all primary versions, plus two explicit investigator edits."""

from collections import Counter
from concurrent.futures import ThreadPoolExecutor

from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.premises import campaign, ledger, grading
from checks.premise_grid.grading import classify
from decision_agent.model import parse_json
from discovery.record import digest, encode
from engineering.workspace import revision
from premise_agent.bench import MODULE, batch, compare
from premise_feedback import ordered
from premise_interaction import interventions, verify_change, corners
from . import evidence, fold, feedback
from .history import HERE

FILE = HERE / "interaction.json"
CROSS = HERE / "interaction_engines.json"


def ranking(orders, indices):
    marked = set(indices)
    return [next((j for j, i in enumerate(s, 1) if i in marked), 0) for s in orders]


def measure(args, engine=None):
    task, rows = args
    if engine:
        engine.key = task
    bench = campaign.bench_for(task, engine)
    bench.check()
    sets = interventions(bench.job)
    programs, assignments = {}, {}
    for r in rows:
        key = r["trial"]["key"]
        sources = evidence.editions(r)
        if task == "fold":
            check(key == "p013", "unexpected investigator target")
            sources.update(
                {k: v for k, v in fold.patches(sources["start"]).items() if k != "current"}
            )
        assignments[key] = {}
        for tag, src in sources.items():
            rid = revision({MODULE: src})
            programs[rid] = src
            assignments[key][tag] = rid
    anchors = bench.job.points()
    points = [*anchors, *(z["input"] for opts in sets.values() for z in opts)]
    lookup = {encode(x): i for i, x in enumerate(points)}
    check(len(lookup) == len(points), "repeated challenge")
    refs = batch(bench.spec_runner, points, engine, "paired.ref")
    check(
        refs[: len(anchors)] == [{"value": {"output": c["output"]}} for c in bench.job.calls],
        "contract",
    )
    readings = {
        r: batch({MODULE: src}, points, engine, "paired.program")
        for r, src in sorted(programs.items())
    }
    states = {
        r: [compare(a, b) for a, b in zip(refs, values, strict=True)]
        for r, values in readings.items()
    }
    check(all(set(v) <= {"same", "different"} for v in states.values()), "unresolved reading")

    def position(x):
        return lookup[encode(x)]

    def cell(r, x):
        i = position(x)
        return dict(input=x, reference=refs[i], actual=readings[r][i], state=states[r][i])

    tables = {}
    for tag, opts in sets.items():
        orders = [ordered(opts, seed) for seed in range(feedback.SEEDS)]
        errors = {
            r: [j for j, z in enumerate(opts) if values[position(z["input"])] == "different"]
            for r, values in states.items()
        }
        paths = {}
        for key, editions in assignments.items():
            paths[key] = {}
            r0 = editions["start"]
            for version, r in editions.items():
                counts = classify(
                    {"errors": errors[r0], "unknown": []}, {"errors": errors[r], "unknown": []}
                )
                profile = dict(
                    changes={k: len(v) for k, v in counts.items()},
                    ranks=ranking(orders, errors[r]),
                    introduced=ranking(orders, counts["introduced"]),
                )
                if tag == "both" and (errors[r] or errors[r0]):
                    # A paired-only failure for this public anchor has three green neighbours.
                    isolated = [
                        j
                        for j in errors[r]
                        if all(
                            states[r][position(x)] == "same"
                            for x in corners(bench.job, opts[j])[:-1]
                        )
                    ]
                    profile["isolated"] = len(isolated)
                    novel = [
                        j
                        for j in counts["introduced"]
                        if j in isolated
                        and all(
                            states[r0][position(x)] == "same"
                            for x in corners(bench.job, opts[j])[:-1]
                        )
                    ]
                    profile["new_isolated"] = len(novel)
                    if novel:
                        n = ranking(orders, novel)[0]
                        sample = opts[orders[0][n - 1]]
                        proof = bench.certify(
                            programs[r], sample["control"], cell(r, sample["input"])
                        )
                        check(proof, "unconfirmed change")
                        trace = verify_change(
                            bench,
                            programs[r0],
                            programs[r],
                            sample,
                            cell(r0, sample["input"]),
                            proof,
                        )
                        check(
                            trace and trace["isolated"] and trace["status"] == "introduced",
                            "unstable",
                        )
                        profile.update(
                            witness=dict(rank=n, experiment=sample, proof=proof, trace=trace)
                        )
                paths[key][version] = profile
        tables[tag] = dict(size=len(opts), inputs=digest(opts), errors=errors, paths=paths)
    return dict(
        programs=assignments,
        points=digest(points),
        reference=digest(refs),
        outputs={r: digest(v) for r, v in readings.items()},
        tables=tables,
    )


def findings(rows, grades, results):
    tags = ("swap", "insert", "both")
    revised = {}
    changed = {}
    opportunities = Counter()
    errors = Counter()
    regressions = {}
    sizes = {tag: sum(r["tables"][tag]["size"] for r in results.values()) for tag in tags}
    for key, row in evidence.starts(rows).items():
        r = results[row["trial"]["task"]]
        for tag in tags:
            t = r["tables"][tag]
            opportunities[tag] += int(t["size"] > 0)
            errors[tag] += int(bool(t["errors"][r["programs"][key]["start"]]))
            for name, q in t["paths"][key].items():
                if name not in fold.PROGRAMS and q["changes"]["introduced"]:
                    regressions.setdefault(key, {}).setdefault(name, {})[tag] = q["changes"][
                        "introduced"
                    ]
        for arm, p in grades[key]["paths"].items():
            result = p["outcome"]
            if p["version"] and any(
                t["errors"][r["programs"][key][p["version"]]] for t in r["tables"].values()
            ):
                if result == "good":
                    changed.setdefault(arm, []).append(key)
                result = "miss"
            revised.setdefault(arm, Counter()).update([result])
    return dict(
        sizes=sizes,
        opportunities=opportunities,
        errors=errors,
        revised=revised,
        changed=changed,
        regressions=regressions,
    )


def run(create=False, engine=None, tables=False):
    rows = ledger.records()
    work = evidence.task_rows(rows)
    if tables:
        check(not engine and not create, "read-only")
        results = parse_json(FILE.read_text("utf8"))["results"]
    else:
        if engine:
            values = [measure(a, engine) for a in work]
        else:
            with ThreadPoolExecutor(4) as pool:
                values = list(pool.map(measure, work))
        results = dict(zip([v[0] for v in work], values, strict=True))
    scores = parse_json(grading.REPORT.read_text("utf8"))
    summary = findings(rows, scores, results)
    data = dict(
        archive=text_hash(ledger.RECEIPTS),
        scores=text_hash(grading.REPORT),
        results=results,
        summary=summary,
    )
    publish_or_check(FILE, data, create and not engine)
    if engine:
        publish_or_check(CROSS, {"report": digest(data), **engine.report()}, create)
        check(not engine.different, "paired disagreement")
    print("A", summary)
    for name, t in results["fold"]["tables"].items():
        p = t["paths"]["p013"]
        q = p["constant"]
        print(
            name,
            t["size"],
            {k: v["changes"] for k, v in p.items()},
            "isolated",
            q.get("new_isolated"),
            "first",
            q["introduced"][0],
            "within six",
            sum(0 < x <= 6 for x in q["introduced"]),
        )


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
