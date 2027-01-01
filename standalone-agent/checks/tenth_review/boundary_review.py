"""Challenge sealed public deliveries after formal scoring. Never changes the primary scores."""
from __future__ import annotations
from argparse import ArgumentParser
from collections import defaultdict
import json
from checks.engineering.ledger import check
from checks.green_review.engines import same_cell
from checks.tenth.sources import tree
from checks.tenth.tickets import steps
from checks.tenth.reserve import inputs
from discovery.record import digest, encode
from integrated_agent.runtime import Runtime, probe
from .account import HERE, records, publish
from .grading import final_copy, key, outcome
from .second_edit import FROZEN
from .second_review import RESULT
from .boundary import cases

TARGET = HERE / "boundary_results.json"


def portfolio():
    plans = {}
    submit = []
    for row in records():
        result = outcome(row)
        if not result["delivered"]:
            continue
        h, files = final_copy(row)
        sig = key(h, files)
        plans[sig] = (h, files)
        t = row["trial"]
        submit.append(
            dict(
                key=t["key"],
                arm=t["arm"],
                group="main" if t["wave"] < 3 else "repeat",
                copy=sig,
                qualified=result["ok"],
            )
        )
    states = json.loads(RESULT.read_bytes())["items"]
    for row in json.loads(FROZEN.read_bytes()):
        t = row["trial"]
        r = states[t["key"]]
        if not r["public"]:
            continue
        files = tree(t["h"]) | row["delta"]
        sig = key(t["h"], files)
        check(sig == r["copy"], "different follow-up")
        plans[sig] = (t["h"], files)
        submit.append(dict(key=t["key"], arm=t["arm"], group="second", copy=sig, qualified=r["ok"]))
    return plans, submit


def measure(rt, v8, h, files, bodies):
    program = rt.compile(files, steps(h)[-1].surface.entries)
    values = rt.run(program, bodies)
    checks = v8(
        program,
        {str(i): same_cell(src, v) for i, (src, v) in enumerate(zip(bodies, values, strict=True))},
    )
    check(len(checks) == len(values), "incomplete browser run")
    uncertain = {
        str(i): checks[str(i)]
        for i, v in enumerate(values)
        if checks[str(i)] != "pass" or v.get("error") not in (None, "exception")
    }
    return values, uncertain


def compare(observations, reference):
    values, issues = observations
    ref, unusable = reference
    excluded = sorted(
        set(map(int, issues))
        | set(map(int, unusable))
        | {i for i, v in enumerate(ref) if "error" in v}
    )
    matchable = [i for i in range(len(values)) if i not in excluded]
    diff = [i for i in matchable if encode(values[i]) != encode(ref[i])]
    return dict(
        cells=len(values),
        unconfirmed=excluded,
        different=diff,
        trace=digest(values),
        engines=issues,
        actual={str(i): values[i] for i in diff},
    )


def witnesses(rt, v8, plans, submit):
    cases_ = [
        (
            "b05-2e7ffcc-zcode",
            probe(
                "const q=load('src/quantile.js').quantileSorted;return [q(x,0),q(x,1)];",
                [4, 3, 2, 1],
            ),
        ),
        ("b38-73413b9-deepseek", steps("73413b9")[-1].surface.programs([inputs("73413b9")[12]])[0]),
    ]
    result = {}
    for name, body in cases_:
        sig = next(r["copy"] for r in submit if r["key"] == name)
        h, files = plans[sig]
        test = {}
        for tag, f in [("prior", tree(h)), ("reference", tree(h, True)), ("candidate", files)]:
            observation, issues = measure(rt, v8, h, f, [body])
            check(not issues, "unconfirmed witness")
            test[tag] = observation[0]
        check(test["candidate"] != test["reference"], "witness not reproduced")
        result[name] = test
    return result


def summary(submit, reports):
    result = defaultdict(lambda: defaultdict(list))
    for x in submit:
        v = reports[x["copy"]]
        item = dict(
            key=x["key"],
            qualified=x["qualified"],
            different=len(v["different"]),
            unconfirmed=len(v["unconfirmed"]),
        )
        result[x["group"]][x["arm"]].append(item)
    return {
        g: {
            a: dict(
                public=len(rows),
                qualified=sum(r["qualified"] for r in rows),
                flagged=[r["key"] for r in rows if r["qualified"] and r["different"]],
                uncertain=[r["key"] for r in rows if r["qualified"] and r["unconfirmed"]],
                retained=sum(
                    r["qualified"] and not r["different"] and not r["unconfirmed"] for r in rows
                ),
            )
            for a, rows in variants.items()
        }
        for g, variants in result.items()
    }


def run(v8):
    plans, submit = portfolio()
    rt = Runtime()
    refs = {}
    reports = {}
    for h, (points, bodies) in sorted(cases().items()):
        answer = measure(rt, v8, h, tree(h, True), bodies)
        baseline = measure(rt, v8, h, tree(h), bodies)
        old = compare(baseline, answer)
        refs[h] = dict(inputs=points, labels=answer[0], engines=answer[1], old=old)
        count = 0
        for sig, (task, files) in sorted(plans.items()):
            if h != task:
                continue
            test = compare(measure(rt, v8, h, files, bodies), answer)
            test["preserved_by_reference"] = [
                i
                for i in test["different"]
                if i not in old["different"] and i not in old["unconfirmed"]
            ]
            reports[sig] = test
            count += 1
        print(h, count, "versions", len(old["different"]), "old discrepancies", flush=True)
    return dict(
        references=refs,
        copies=reports,
        summary=summary(submit, reports),
        controls=witnesses(rt, v8, plans, submit),
    )


def verify():
    raw = json.loads(TARGET.read_bytes())
    plans, submit = portfolio()
    check(plans.keys() == raw["copies"].keys(), "different boundary portfolio")
    for h, (xs, _) in cases().items():
        ref = raw["references"][h]
        check(ref["inputs"] == xs and len(ref["labels"]) == len(xs), "different boundary checks")
    for sig, v in raw["copies"].items():
        ref = raw["references"][sig[:7]]
        check(
            v["cells"] == 24 and not set(v["different"]) & set(v["unconfirmed"]),
            "invalid boundary count",
        )
        check(set(map(str, v["different"])) == v["actual"].keys(), "missing discrepancy")
        for i in v["different"]:
            check(encode(v["actual"][str(i)]) != encode(ref["labels"][i]), "spurious discrepancy")
    check(raw["summary"] == summary(submit, raw["copies"]), "wrong comparison")
    return raw


if __name__ == "__main__":
    p = ArgumentParser()
    p.add_argument("--create", action="store_true")
    args = p.parse_args()
    from checks.engineering_v8 import browser

    with browser() as (_, v8):
        result = run(v8)
    publish(TARGET, result, args.create)
    verify()
    print(len(result["copies"]), "distinct versions", len(result["references"]) * 24, "new cases")
