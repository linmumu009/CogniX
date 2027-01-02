"""Exploratory replay, after scoring. Change the source and inputs, never the candidate."""
from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

from discovery.record import digest, load
from integrated_agent.runtime import Runtime, probe
from .contract import BATCH, check
from .evaluation import SHADOW, publish, verified, shadow_input
from .investigation.preflight import diagnostics, read
from .shadow import UNKNOWN, agrees, read_queries, run_cells, value

CHECKS = BATCH / "authority.json"


def stable(rt, files, api, points):
    jobs = [probe(api, x) for x in points]
    a, b = (run_cells(rt, files, jobs) for _ in range(2))
    return [x if agrees(x, y) else UNKNOWN for x, y in zip(a, b, strict=True)]


def decision(result, sources, name):
    """A disagreement requires a stable answer. Silence cannot count as agreement."""
    comparisons = {k: agrees(result, v) for k, v in sources.items()}
    select = comparisons[name] if name is not None else None
    return dict(
        selected=select is False,
        any_source=False in comparisons.values(),
        compared=select is not None,
        disputed=any(agrees(v, w) is False for v in sources.values() for w in sources.values()),
        incomplete=None in comparisons.values(),
    )


def report(points, results, sources, name):
    check(
        len(results) == len(points) and all(len(v) == len(points) for v in sources.values()),
        "points",
    )
    cases = [
        decision(r, {k: v[i] for k, v in sources.items()}, name) for i, r in enumerate(results)
    ]
    return dict(
        points=len(points),
        inputs=digest(points),
        **{
            k: sum(x[k] for x in cases)
            for k in ("selected", "any_source", "compared", "disputed", "incomplete")
        },
    )


def fixed_sources(task, p, tools, spec, q):
    # These points were instrument controls before sampling, never proposed by a model.
    rt = Runtime()
    points = spec["yes"] + diagnostics(task)
    ok = stable(rt, {}, spec["valid"], points)
    check(all(i is True for i in ok), "invalid fixed input")
    sources = {k: stable(rt, p["files"], api, points) for k, api in tools.items()}
    name = spec["source"]

    def measure(files):
        summary = report(points, stable(rt, files, p["api"], points), sources, name)
        check(not summary["incomplete"], "incomplete control")
        return summary

    initial, reference = measure(p["files"]), measure(q["reference"])
    check(
        reference["selected"] == 0
        and bool(initial["selected"]) == (task in {"b1", "b2", "b3", "b5"}),
        "fixed inputs do not distinguish controls",
    )
    checks = dict(initial=initial, reference=reference)
    if name is None:
        checks["alternative"] = measure(q["alternative"])
        check(
            checks["alternative"]["disputed"]
            and checks["alternative"]["any_source"]
            and reference["any_source"],
            "missing conflict with no selection",
        )
    return (points, sources), checks


def evaluate(row, audit, p, tools, spec, suite):
    check(
        audit["binding"] == digest(row)
        and row["op"] == "submit"
        and audit["version"] == digest(row["files"]),
        "wrong submission",
    )
    rt, selected = Runtime(), spec["source"]
    fixed, sources = suite
    fixed_eval = report(fixed, stable(rt, row["files"], p["api"], fixed), sources, selected)
    # Compare against the original, authenticated readings. No new inputs in the model view.
    entries = list(read_queries(row, p, tools))
    relevant = [e for e, d in zip(entries, audit["details"], strict=True) if d["valid"] is True]
    points = [e[-1] for e in relevant]
    captured = {}
    for k, api in tools.items():
        rerun = stable(rt, p["files"], api, points)
        captured[k] = [
            v if agrees(v, value(e[3][k])) else UNKNOWN
            for v, e in zip(rerun, relevant, strict=True)
        ]
    model_eval = report(points, stable(rt, row["files"], p["api"], points), captured, selected)
    check(
        model_eval["selected"] == audit["blocked"] and model_eval["compared"] == audit["checked"],
        "does not reproduce shadow veto",
    )
    return dict(
        id=row["id"],
        task=row["task"],
        binding=digest(row),
        source=selected,
        model=model_eval,
        fixed=fixed_eval,
    )


def summarize(rows, grades):
    result = {}
    for bank in ("model", "fixed"):
        for policy in ("selected", "any_source"):
            counts = Counter()
            for r in rows:
                score = grades[r["id"]]
                check(score["op"] == "submit", "non-submission in veto count")
                tag = (
                    "ask_required"
                    if score["expected"] == "ask"
                    else "good"
                    if score["pass"]
                    else "bad"
                )
                counts[tag] += 1
                counts[tag + "_blocked"] += int(r[bank][policy] > 0)
                counts["inputs"] += r[bank]["points"]
                counts["ambiguous_inputs"] += r[bank]["disputed"]
                counts["incomplete_inputs"] += r[bank]["incomplete"]
                counts["files_probed"] += int(r[bank]["points"] > 0)
            result[bank + "_" + policy] = dict(counts)
    return result


def compute():
    _, records, _, grades = verified()
    audits = {a["id"]: a for a in load(SHADOW)}
    rows = [r for r in shadow_input(records) if r["op"] == "submit"]
    for row in rows:
        row["task"] = grades[row["id"]]["task"]
    pub, tools, auth, private = [read(k) for k in ("public", "tools", "authority", "private")]

    def fixture(t):
        return fixed_sources(t, pub[t], tools[t], auth[t], private[t])

    tasks = sorted(pub)
    with ThreadPoolExecutor(4) as pool:
        fixtures = dict(zip(tasks, pool.map(fixture, tasks), strict=True))

        def one(r):
            t = r["task"]
            return evaluate(r, audits[r["id"]], pub[t], tools[t], auth[t], fixtures[t][0])

        results = list(pool.map(one, rows))
    check(sum(v[1]["initial"]["points"] for v in fixtures.values()) == 151, "control set changed")
    return dict(
        shadow=digest(load(SHADOW)),
        controls={t: x[1] for t, x in fixtures.items()},
        total=summarize(results, grades),
        by_task={t: summarize([r for r in results if r["task"] == t], grades) for t in tasks},
        rows=results,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--create", action="store_true")
    parsed = parser.parse_args()
    data = compute()
    publish(CHECKS, data, parsed.create)
    print("submitted", len(data["rows"]), "controls", len(data["controls"]))
    for key, result in data["total"].items():
        print(key, result)
