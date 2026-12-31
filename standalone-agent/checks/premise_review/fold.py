"""Diagnose one actual escape. Never rescore the original decisions in place."""

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from itertools import product

from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.premises import campaign, downstream, ledger
from checks.premise_grid.grading import classify
from checks.premise_callers.evaluation import population
from discovery.record import digest, encode
from premise_agent.bench import MODULE, batch, compare, legal_result
from premise_agent.domain import accepts
from premise_feedback import candidates
from . import evidence
from .history import HERE

FILE = HERE / "fold.json"
CROSS = HERE / "fold_engines.json"
PROGRAMS = ("current", "constant", "indent")


def patches(source):
    old = "end = i + endStep;"
    check(source.count(old) == 1, "unexpected newline branch")
    return {
        "current": source,
        "constant": source.replace(old, "end = i + endStep + 1;"),
        "indent": source.replace(old, "end = i + indent.length + endStep;"),
    }


def four():
    return [
        dict(text=t, width=3, indent=pad, offset=0)
        for t, pad in product(("a b", "\na b"), ("", " "))
    ]


def levels():
    return [
        dict(text="\na " + "b" * (size - 2), width=w, indent=" " * d, offset=a)
        for size, w, d, a in product(range(3, 19), range(3, 19), (0, 1, 2, 4), (0, 3, 12))
    ]


def prediction(x):
    length = len(x["text"]) - 1
    indent = len(x["indent"])
    step = max(1, 1 + x["width"] - indent)
    ref = length >= step + indent
    return dict(library=ref, current=length >= step, constant=length >= step + 1, indent=ref)


def groups(job, record):
    def unique(pts):
        return list({encode(p): p for p in pts}.values())

    return {
        "public": job.points(),
        "tried": unique(m["input"] for r in record["review"].values() for m in r["measurements"]),
        "hidden": downstream.inputs("fold"),
        "audit": evidence.read()["fold"]["inputs"],
        "callers": [c["input"] for c in population()["fold"] if c["inside"]],
        "four": four(),
        "novel": [z["input"] for z in candidates(job)],
        "seen": [z["input"] for z in candidates(job, novel=False)],
        "grid": levels(),
    }


def classify_groups(points, ids, readings):
    ref = readings["library"]
    result = {}
    for name, positions in ids.items():
        observations = {}
        for k in PROGRAMS:
            check(
                all(compare(ref[i], readings[k][i]) != "unknown" for i in positions),
                "unknown version",
            )
            observations[k] = {
                "errors": [
                    j for j, i in enumerate(positions) if compare(ref[i], readings[k][i]) != "same"
                ],
                "unknown": [],
            }
        deltas = {k: classify(observations["current"], observations[k]) for k in PROGRAMS[1:]}
        result[name] = {
            "n": len(positions),
            "errors": {k: len(v["errors"]) for k, v in observations.items()},
            "changes": {k: {tag: len(js) for tag, js in d.items()} for k, d in deltas.items()},
        }
    trace = []
    compare_rules = Counter()
    by_indent = {i: Counter() for i in ("0", "1", "2", "4")}
    unique_shapes = {}
    for i in ids["grid"]:
        x = points[i]
        guess = prediction(x)
        d = by_indent[str(len(x["indent"]))]
        for k, v in readings.items():
            check(legal_result(v[i]), "no rendering")
            output = v[i]["value"]["output"]
            actual = "a\n" in output
            compare_rules[k] += int(guess[k] != actual)
        actual = {k: compare(ref[i], readings[k][i]) for k in PROGRAMS}
        d.update(n=1, **{k: int(v == "different") for k, v in actual.items()})
        state = tuple(actual.values())
        if state not in unique_shapes:
            unique_shapes[state] = i
    for i in sorted(set(ids["four"]) | set(unique_shapes.values())):
        trace.append(
            {"input": points[i], **{k: v[i]["value"]["output"] for k, v in readings.items()}}
        )
    return {
        "groups": result,
        "prediction_errors": compare_rules,
        "by_indent": by_indent,
        "examples": trace,
    }


def run(create=False, engine=None):
    if engine:
        engine.key = "p013"
    row = next(r for r in ledger.records() if r["trial"]["key"] == "p013")
    check(row["trial"]["origin"] == "live" and row["trial"]["task"] == "fold", "case mismatch")
    bench = campaign.bench_for("fold", engine)
    sources = patches(evidence.editions(row)["start"])
    sets = groups(bench.job, row)
    cases = {encode(x): x for group in sets.values() for x in group}
    points = list(cases.values())
    check(all(accepts(bench.job.spec, x) for x in points), "outside compatibility mandate")
    index = {encode(x): i for i, x in enumerate(points)}
    ids = {k: [index[encode(x)] for x in v] for k, v in sets.items()}
    check(
        len(set(ids["grid"])) == 3072
        and not (
            set(ids["four"][-1:])
            & set(ids["tried"] + ids["public"] + ids["hidden"] + ids["audit"] + ids["callers"])
        ),
        "not independent of earlier tests",
    )
    files = {"library": bench.spec_runner, **{k: {MODULE: code} for k, code in sources.items()}}

    def measure(pair):
        k, f = pair
        return batch(f, points, engine, "line." + k)

    if engine:
        values = [measure(a) for a in files.items()]
    else:
        with ThreadPoolExecutor(4) as pool:
            values = list(pool.map(measure, files.items()))
    readings = dict(zip(files, values, strict=True))
    summary = classify_groups(points, ids, readings)
    i = ids["four"][-1]
    r = dict(
        input=points[i],
        reference=readings["library"][i],
        actual=readings["current"][i],
        state="different",
    )
    proof = bench.certify(sources["current"], 0, r)
    check(proof, "failed to reproduce original defect")
    report = {
        "archive": text_hash(ledger.RECEIPTS),
        "proof": proof,
        "unique": len(points),
        "order": digest(points),
        "groups": digest(ids),
        "sources": {k: digest(f) for k, f in files.items()},
        "readings": {k: digest(v) for k, v in readings.items()},
        "summary": summary,
    }
    publish_or_check(FILE, report, create and not engine)
    if engine:
        publish_or_check(CROSS, {"report": digest(report), **engine.report()}, create)
        check(not engine.different, "different fold behavior")
    print("distinct", len(points), "rule discrepancies", summary["prediction_errors"])
    for label, out in summary["groups"].items():
        print(label, out["n"], out["errors"])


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
