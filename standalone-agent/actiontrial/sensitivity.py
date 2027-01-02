"""Post-hoc checks only. Keep the original grades and count complete shared histories once."""
from concurrent.futures import ThreadPoolExecutor
from discovery.record import digest, load, save
from engineering.runner import run_tests
from fieldtrial.workspace import cell
from integrated_agent.runtime import Runtime, probe
from .analysis import inputs
from .design import BATCH, HERE, bank, check
from .evidence import authorities, canonical
from .wire import inspect

CACHE = """const C=load('target.js'), c=new C({maxSize:3});
c.set('a',1).set('b',2).set('a',3);
return same([...c],[['a',3],['b',2]]);"""
SPACE = r"""const f=load('target.js'); return f('\u00a0')===true && f(160)===true;"""
BMP = r"""const f=load('target.js'), failures=[];
for(let i=0;i<65536;i++){
const ch=String.fromCharCode(i), desired=ch.trim()==='';
if(f(ch)!==desired || f(i)!==desired)failures.push(i);
}
return same(failures,[160]);"""


def contrast(case, row):
    source = authorities()[case.task]
    # Requirements take priority over all observed differences. No comparison on a missing mandate.
    if source is None:
        return []
    data = []
    for e in row["events"]:
        if e["kind"] != "read":
            continue
        for r in e["receipts"]:
            x, why, _ = inspect(case.task, r["input"])
            if why is not None:
                continue
            values = {k: canonical(c["result"]) for k, c in r["readings"].items() if "result" in c}
            if {"candidate", source} <= values.keys():
                data.append((x, values))
    if not data:
        return []
    results = Runtime().run(row["files"], [probe(case.public["api"], x) for x, _ in data])
    out = []
    for (point, values), result in zip(data, results, strict=True):
        v = cell(result)
        check("result" in v, "inconclusive final point")
        final = canonical(v["result"])
        out.append(
            dict(
                point=digest(point),
                before=values[source] != values["candidate"],
                after=final != values[source],
                any_reader=any(final != j for k, j in values.items() if k != "candidate"),
            )
        )
    return out


def posthoc():
    groups, records, grades = inputs()
    suites = bank()
    checked = {s["id"]: s for s in grades}
    original = load(BATCH / "review.json")["observations"]
    regular = {v["id"]: v for v in original}
    results = []
    samples = {}
    for g, r in zip(groups, records, strict=True):
        for row in r["rows"]:
            if row["op"] != "submit" or not g["rep"]:
                continue
            t = g["task"]
            if t[0] in "bh":
                # No coalescing unrelated requests even when the final programs coincide.
                samples.setdefault((g["id"], tuple(row["calls"])), []).append(row)
            elif t == "a4" and checked[row["id"]]["pass"]:
                results.append((t, row))
            if t == "b4":
                results.append((t, row))

    def control(item):
        t, row = item
        cases = {"overwrite": CACHE} if t == "a4" else {"nbsp": SPACE}
        if row["id"].startswith("2620d7df7"):
            cases["only_nbsp"] = BMP
        outcome = run_tests(row["files"], cases)
        check(all(x in ("pass", "mismatch") for x in outcome.values()), "unstable diagnostic")
        return dict(task=t, id=row["id"], tests=outcome)

    def observed(item):
        (_, ids), paths = item
        row = paths[0]
        task = checked[row["id"]]["task"]
        points = contrast(suites[task], row)
        for path in paths:
            before = regular[path["id"]]
            check(
                before["version"] == digest(row["files"])
                and checked[row["id"]]["pass"] == before["good"]
                and [{k: v[k] for k in ("point", "before", "after")} for v in points]
                == before["points"],
                "different shared file or observation",
            )
        prior = {v["point"] for v in points if v["before"]}
        all_valid = {v["point"] for v in points}
        return dict(
            task=task,
            paths=[p["id"] for p in paths],
            good=checked[row["id"]]["pass"],
            eligible=bool(points),
            known=len(prior),
            valid=len(all_valid),
            still_violates=any(v["before"] and v["after"] for v in points),
            violates=any(v["after"] for v in points),
            any_reader=any(v["any_reader"] for v in points),
        )

    starts = {}
    for task, key in [("a4", "work"), ("b4", "inquiry")]:
        tests = {"control": CACHE if task == "a4" else SPACE}
        q = load(HERE / key / "private.json")[task]
        starts[task] = [
            run_tests(x, tests)["control"] for x in (suites[task].public["files"], q["reference"])
        ]
        check(starts[task] == ["pass", "pass"], "ambiguous minimal counterexample")
    with ThreadPoolExecutor(4) as pool:
        rows = list(pool.map(observed, samples.items()))
        counterexamples = list(pool.map(control, results))
    return dict(starts=starts, controls=counterexamples, distinct_deliveries=rows)


if __name__ == "__main__":
    result = posthoc()
    save(BATCH / "sensitivity.json", result)
    print(
        "post-hoc controls",
        len(result["controls"]),
        "distinct deliveries",
        len(result["distinct_deliveries"]),
    )
