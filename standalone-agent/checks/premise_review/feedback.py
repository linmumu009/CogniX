"""Post-hoc check of output-to-input contrasts against all accepted primary originals and edits."""

from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor

from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.premise_grid import catalog, ledger as later
from checks.premises import ledger, campaign, grading
from decision_agent.model import parse_json
from discovery.record import digest
from engineering.workspace import revision
from premise_agent.bench import MODULE, batch, compare
from premise_feedback import candidates, ordered
from . import evidence
from .history import HERE

FILE = HERE / "feedback.json"
CROSS = HERE / "feedback_engines.json"
SEEDS = 32
TAGS = ("novel", "seen")


def measure(args, engine=None):
    task, rows = args
    if engine:
        engine.key = task
    bench = campaign.bench_for(task, engine)
    programs = {}
    assignments = {}
    for r in rows:
        assignments[r["trial"]["key"]] = a = {}
        for k, code in evidence.editions(r).items():
            rid = revision({MODULE: code})
            programs[rid] = code
            a[k] = rid
    data = {}
    for tag in TAGS:
        variants = list(candidates(bench.job, novel=tag == "novel"))
        points = [p["input"] for p in variants]
        orders = [ordered(variants, seed) for seed in range(SEEDS)]
        refs = batch(bench.spec_runner, points, engine, "transfer.reference")
        results = {}
        for rid, code in sorted(programs.items()):
            outputs = batch({MODULE: code}, points, engine, "transfer.candidate")
            states = [compare(x, y) for x, y in zip(refs, outputs, strict=True)]
            check("unknown" not in states, "unreadable intervention")
            errors = {i for i, v in enumerate(states) if v == "different"}
            ranks = [next((i for i, p in enumerate(s, 1) if p in errors), 0) for s in orders]
            profile = dict(output=digest(outputs), errors=sorted(errors), ranks=ranks)
            if errors:
                j = orders[0][ranks[0] - 1]
                claim = variants[j]
                reading = dict(
                    input=points[j], reference=refs[j], actual=outputs[j], state="different"
                )
                proof = bench.certify(code, claim["control"], reading)
                check(proof, "unreproducible failure")
                profile.update(experiment=claim, proof=proof)
            results[rid] = profile
        data[tag] = dict(
            count=len(points), inputs=digest(variants), reference=digest(refs), results=results
        )
    return dict(programs=assignments, studies=data)


def findings(rows, grades, results):
    recalculated = defaultdict(Counter)
    added = defaultdict(list)
    report = defaultdict(Counter)
    acted = defaultdict(list)
    methods = {z: [0] * SEEDS for z in TAGS}
    for r in rows:
        k = r["trial"]["key"]
        g = grades[k]
        if g["screened"]:
            continue
        data = results[r["trial"]["task"]]
        ids = data["programs"][k]
        first = ids["start"]
        for tag in TAGS:
            table = data["studies"][tag]
            profile = table["results"][first]
            ranks = profile["ranks"]
            report[tag].update(
                active=int(bool(table["count"])),
                total=table["count"],
                six_inputs=min(table["count"], 6),
                found=int(bool(profile["errors"])),
                six_hits=int(0 < ranks[0] <= 6),
            )
            for i, t in enumerate(ranks):
                methods[tag][i] += int(0 < t <= 6)
            if profile["errors"] and not g["versions"]["start"]["failures"]:
                added[tag].append(k)
        for a, p in g["paths"].items():
            version = p["version"]
            state = p["outcome"]
            if version and any(data["studies"][z]["results"][ids[version]]["errors"] for z in TAGS):
                if state == "good":
                    acted[a].append(k)
                state = "miss"
            recalculated[a].update([state])
    unique = {tag: sum(q["studies"][tag]["count"] for q in results.values()) for tag in TAGS}
    return dict(
        exposure=report,
        by_seed=methods,
        unique=unique,
        new_initial=added,
        revised=recalculated,
        changed=acted,
    )


def run(create=False, engine=None, tables=False):
    rows = ledger.records()
    work = evidence.task_rows(rows)
    if tables:
        check(not create and not engine, "read-only")
        results = parse_json(FILE.read_text("utf8"))["results"]
    else:
        if engine:
            values = [measure(a, engine) for a in work]
        else:
            with ThreadPoolExecutor(4) as pool:
                values = list(pool.map(measure, work))
        results = dict(zip([q[0] for q in work], values, strict=True))
    scores = parse_json(grading.REPORT.read_text("utf8"))
    finite = {
        r["trial"]["key"]: len(list(candidates(catalog.get(r["trial"]["task"]))))
        for r in later.records()
        if r["paths"]
    }
    data = dict(
        archive=text_hash(ledger.RECEIPTS),
        scores=text_hash(grading.REPORT),
        results=results,
        finite=finite,
        summary=findings(rows, scores, results),
    )
    publish_or_check(FILE, data, create and not engine)
    if engine:
        publish_or_check(CROSS, {"report": digest(data), **engine.report()}, create)
        check(not engine.different, "different behavior")
    print("new inputs", data["summary"]["unique"], "changed", dict(data["summary"]["changed"]))
    print("revised", dict(data["summary"]["revised"]))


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
