"""Additional measurements on a fixed input bank. Never imported by the online loop."""
from concurrent.futures import ThreadPoolExecutor
from collections import defaultdict
from random import Random
from time import perf_counter_ns
from actiontrial.evidence import canonical
from discovery.record import digest, encode, load
from fieldtrial.workspace import cell
from integrated_agent.runtime import Runtime, probe
from .design import NEW, bank, TASKS, check
from .observations import interpret
from .validation import samples


def stock(case):
    # Unique JSON values only. Compute expected results once from each independent reader.
    t = case.task
    reference = load(TASKS[t[0]] / "private.json")[t]["reference"]
    items = {}
    for x in samples(t, 640):
        check(interpret(t, encode(x))[1] is None, "outside public domain")
        items.setdefault(canonical(x), x)
    points = list(items.values())

    def read(files, api):
        return [cell(r) for r in Runtime().run(files, [probe(api, x) for x in points])]

    reader = read(case.public["files"], case.tools[case.source])
    comparison = read(reference, case.public["api"])
    check(
        canonical(reader) == canonical(comparison) and all("result" in x for x in reader),
        "reader/reference disagreement " + t,
    )
    return [dict(x=x, target=r["result"]) for x, r in zip(points, reader, strict=True)]


def inventory():
    cases = bank("tv")
    tasks = [t for t in NEW if cases[t].source]
    with ThreadPoolExecutor(3) as pool:
        return dict(zip(tasks, pool.map(stock, [cases[t] for t in tasks]), strict=True))


def check_program(case, files, items):
    jobs = []
    # Keep expected values outside of the module. A fresh VM and module per block of 32.
    for index in range(0, len(items), 32):
        current = items[index : index + 32]
        jobs.append(
            "const ps=JSON.parse("
            + encode(encode(current))
            + ");\n"
            + "const call=(load,x)=>{\n"
            + case.public["api"]
            + "\n};\n"
            + "const out=[];for(const p of ps){try {const actual=call(load,p.x); "
            "out.push(same(actual,p.target)?'ok':'diff');} catch {out.push('error')}} "
            "return JSON.stringify(out);"
        )
    states = []
    results = Runtime().run(files, jobs)
    for n, record in enumerate(results):
        length = min(32, len(items) - 32 * n)
        state = record.get("value", ["unknown"] * length)
        check(
            len(state) == length and set(state) <= {"ok", "diff", "error", "unknown"},
            "bad comparison",
        )
        states.extend(state)
    check(len(states) == len(items), "unmatched comparisons")
    return states


def pressure(bundle, inventory):
    seal, _, archive, _ = bundle
    cases = bank("tv")
    programs = {}
    for g, r in zip(seal["groups"], archive["records"], strict=True):
        if g["panel"] != "n" or g["task"] not in inventory:
            continue
        for v in r["rows"]:
            if v["op"] == "submit":
                programs[g["task"], digest(v["files"])] = v["files"]

    def observe(k):
        return check_program(cases[k[0]], programs[k], inventory[k[0]])

    with ThreadPoolExecutor(4) as pool:
        lookup = dict(zip(programs, pool.map(observe, programs), strict=True))

    found = {}
    repeats = {}
    for g, r in zip(seal["groups"], archive["records"], strict=True):
        t = g["task"]
        if g["panel"] != "n" or t not in inventory:
            continue
        seen = set()
        for event in r["base"]["events"]:
            if event["kind"] != "read":
                continue
            for obs in event["receipts"]:
                x, why = interpret(t, obs["input"])
                if why is None:
                    seen.add(canonical(x))
        use = [i for i, item in enumerate(inventory[t]) if canonical(item["x"]) not in seen]
        for v in r["rows"]:
            if v["op"] != "submit":
                continue
            version = digest(v["files"])
            checks = lookup[t, version]
            first = next((i for i in use if checks[i] != "ok"), None)
            result = dict(
                task=t,
                version=version,
                n=len(use),
                omitted=len(checks) - len(use),
                differences=sum(checks[i] == "diff" for i in use),
                errors=sum(checks[i] == "error" for i in use),
                unknown=sum(checks[i] == "unknown" for i in use),
                first=None,
            )
            if first is not None:
                key = (t, version, first)
                item = inventory[t][first]
                if key not in repeats:
                    call = probe(cases[t].public["api"], item["x"])
                    [raw] = Runtime().run(v["files"], [call])
                    repeats[key] = cell(raw)
                current = repeats[key]
                if "result" in current:
                    outcome = (
                        "different"
                        if canonical(current["result"]) != canonical(item["target"])
                        else "not_reproduced"
                    )
                else:
                    outcome = "exception" if current["error"] == "exception" else "unresolved"
                result["first"] = dict(
                    index=first, **item, actual=current, repeat=outcome, original=checks[first]
                )
            found[v["id"]] = result
    return dict(
        bank=digest(inventory),
        versions=len(programs),
        unique_inputs={k: len(v) for k, v in inventory.items()},
        outcomes=found,
    )


def groups_for_benchmark(bundle):
    seal, _, archive, _ = bundle
    cases = bank()
    jobs = []
    for g, r in zip(seal["groups"], archive["records"], strict=True):
        if g["panel"] == "k" or r["ineligible"]:
            continue
        for a in ("K", "A"):
            points = [p for p in r["measure"]["points"] if a == "A" or p["known"]]
            args = [probe(cases[g["task"]].public["api"], p["x"]) for p in points]
            expected = [
                dict(result=p["draft"]) if "draft" in p else dict(error=p["reason"]) for p in points
            ]
            jobs.append((g["id"], a, r["base"]["files"], args, expected))
    return jobs


def times(bundle):
    jobs = groups_for_benchmark(bundle)
    rng = Random(72091)
    costs = defaultdict(dict)
    for rep in range(3):
        rng.shuffle(jobs)
        for gid, a, files, args, expected in jobs:
            start = perf_counter_ns()
            ret = Runtime().run(files, args) if args else []
            us = (perf_counter_ns() - start) // 1000 if args else 0
            check(canonical([cell(r) for r in ret]) == canonical(expected), "unstable timing run")
            row = costs[gid].setdefault(
                a, dict(cells=len(args), us=[], binding=digest([files, args, expected]))
            )
            row["us"].append(us)
    return dict(costs)


def verify_times(bundle, saved):
    expected = {}
    for gid, arm, files, args, values in groups_for_benchmark(bundle):
        expected.setdefault(gid, {})[arm] = (len(args), digest([files, args, values]))
    check(expected.keys() == saved.keys(), "timing coverage")
    for gid, arms in saved.items():
        check(set(arms) == {"K", "A"}, "missing timed comparison")
        for key, row in arms.items():
            check(
                (row["cells"], row["binding"]) == expected[gid][key]
                and len(row["us"]) == 3
                and all(
                    type(t) is int and ((t > 0) == bool(row["cells"])) and t >= 0 for t in row["us"]
                ),
                "bad timing row",
            )
    return sum(len(row["us"]) for arms in saved.values() for row in arms.values() if row["cells"])
