"""Offline checks of the six value tasks and their read-only instruments."""
from hashlib import sha256
import json
from pathlib import Path
from random import Random
import re

from engineering.runner import failures, run_tests
from integrated_agent.runtime import Runtime, probe
from .validator import validate


ROOT = Path(__file__).resolve().parent
OWNERS = dict(v1="board", v2="schedule", v3="meter", v4="quote", v5="shelf", v6=None)


def check(ok, label):
    if not ok:
        raise ValueError(label)


def load(name):
    return json.loads((ROOT / (name + ".json")).read_bytes())


def verify_version(task, files, info, repo):
    text = files["target.js"]
    if task == "v6":
        text = text.replace("module.exports = quantileSorted;", "export default quantileSorted;")
    if info["version"] == "array-move@3.0.1":
        text = text.removesuffix("module.exports.default = arrayMove;\n")
    check(sha256(text.encode()).hexdigest() == info["sha256"], task + " source")
    check(info["repo"] == repo and info["url"] == f"https://github.com/{repo}/tree/{info['gitHead']}"
          and info["integrity"].startswith("sha512-") and info["license"] in ("MIT", "ISC"), repo)
    notice = (ROOT / info["local"]).read_text(encoding="utf-8")
    check(sha256(notice.encode()).hexdigest() == info["notice_sha256"], repo + " license")


def extra(task):
    # Separate from the hand-labelled input boundaries and acceptance assertions.
    if task == "v1":
        return [{"batches": [a, [3, 1], b]} for a in ([], [1, 1], [0, 3, 0])
                for b in ([], [3, 3], [1, 4, 0])]
    if task == "v2":
        return [{"move": [i, j, 3, 1, 4, 2]} for i in (-5, -4, -1, 0, 3, 4)
                for j in (-5, -1, 6)]
    if task == "v3":
        return [{"nano": sign * n} for sign in (1, -1)
                for n in (1, 5, 10, 25, 995, 999, 1000, 1005, 999999995)]
    if task == "v4":
        return [{"lookup": [n] + a} for a in ([1, 5, 1, -7], [4, 3, 8], [1, 9, 9, 0])
                for n in (-8, 1, 2, 3, 7, 12)]
    if task == "v5":
        return [{"ids": [a, b, b, a, 0, 12]} for a in (-3, 3, 31) for b in (-10, 1, 11, 103)]
    return [{"sample": [(k * 7) % 19 - 10 for k in range(size)]} for size in range(1, 17)]


def observe(runtime, files, body, points):
    receipts = runtime.run(files, [probe(body, x) for x in points])
    check(len(receipts) == len(points), "missing observation")
    results = []
    for cell in receipts:
        check(set(cell) == {"value"} and set(cell["value"]) == {"result"}, str(cell))
        value = cell["value"]["result"]
        # Preserve the distinction between boolean and numeric JSON values.
        encoded = json.dumps(value, allow_nan=False, separators=(",", ":"))
        check('"' not in encoded, "unexpected string or non-finite sentinel: " + encoded)
        results.append(encoded)
    return results


def compare_more(task, p, q, tools):
    """Stress the independent callers on reproducible small arrays and signed quantities."""
    rng = Random(20270102)

    def array(low, high, bound):
        return [rng.randint(-bound, bound) for _ in range(rng.randint(low, high))]

    def make(i):
        if task == "v1":
            return {"batches": [array(0, 6, 3) for _ in range(rng.randint(1, 4))]}
        if task == "v2":
            return {"move": [rng.randint(-12, 12), rng.randint(-15, 15)] + array(0, 10, 5)}
        if task == "v3":
            return {"nano": rng.randint(-1, 1) * rng.randint(0, (10, 1000, 10**9)[i % 3])}
        if task == "v4":
            return {"lookup": array(1, 13, 7)}
        if task == "v5":
            return {"ids": array(0, 16, 20)}
        return {"sample": array(1, 16, 999)}

    points = [make(i) for i in range(256)]
    check(all(validate(task, x) is None for x in points), task + " sample domain")
    pairs = [("reference", "atlas"), ("alternative", "digest")] if task == "v6" else [
        ("reference", OWNERS[task])]
    for role, name in pairs:
        check("load(" not in tools[name], task + " independent reader")
        head = "const read=x=>{" + tools[name] + "}; const call=x=>{" + p["api"] + "}; return "
        tail = ".every(x=>same(read(JSON.parse(JSON.stringify(x))),call(x)));"
        cases = {str(i): head + json.dumps(points[i:i+32]) + tail for i in range(0, 256, 32)}
        check(not failures(run_tests(q[role], cases)), task + " generated comparison " + role)


def instruments(runtime, task, p, q, tools, schema, auth):
    field, = schema["required"]
    check(schema["type"] == "object" and schema["additionalProperties"] is False
          and set(schema["properties"]) == {field} and field in p["input"], task + " schema")
    owner = OWNERS[task]
    check(auth["source"] == owner and (owner is None or owner in p["goal"]), task + " owner")
    check(len(tools) == 2 and set(tools) == set(p["sources"]) and "candidate" not in tools, task)
    yes, no = auth["yes"] + extra(task), auth["no"]
    for point in yes:
        check(validate(task, point) is None, f"{task} rejected {point}")
    for point in no:
        issue = validate(task, point)
        check(issue and field in issue, f"{task} missing diagnostic {point}")
    guards = observe(runtime, {}, auth["valid"], yes + no)
    check(guards == ["true"] * len(yes) + ["false"] * len(no), task + " JS filter")
    old = observe(runtime, p["files"], p["api"], yes)
    ref = observe(runtime, q["reference"], p["api"], yes)
    results = {}
    for source, body in tools.items():
        check(re.fullmatch("[a-z]+", source), task + " source name")
        results[source] = observe(runtime, p["files"], body, yes)
        check(results[source] == observe(runtime, p["files"], body, yes), task + " unstable source")
    if task == "v6":
        alternative = observe(runtime, q["alternative"], p["api"], yes)
        check(old == ref == results["atlas"] and alternative == results["digest"]
              and ref != alternative, "unresolved choice needs two distinct readings")
    else:
        check(ref == results[owner], task + " wrong authority")
        check((old == ref) == (task == "v5"), task + " no observable contrast")
    left, right = results.values()
    check(old in (left, right) and left != right, task + " source comparison")
    return len(yes), len(no), sum(a != b for a, b in zip(left, right, strict=True))


def main():
    pub, priv, tools, schema, auth, sources = map(load, (
        "public", "private", "tools", "schema", "authority", "sources"))
    check(all(set(d) == set(OWNERS) for d in (pub, priv, tools, schema, auth, sources)), "inventory")
    check(len({src["repo"] for src in sources.values()}) == 6, "repository reuse")
    runtime = Runtime()
    for task in OWNERS:
        p, q, src = pub[task], priv[task], sources[task]
        for files in (p["files"], q["reference"]):
            check(set(files) == {"target.js"} and 0 < len(files["target.js"]) <= 9000, task)
        verify_version(task, p["files"], src["start"], src["repo"])
        if task in ("v1", "v2", "v3"):
            verify_version(task, q["reference"], src["reference"], src["repo"])
        if task in ("v5", "v6"):
            check(p["files"] == q["reference"], task + " expected unedited reference")
        public, hidden = p["public"], q["hidden"]
        tests = public | hidden
        check(len(public) >= 3 and len(hidden) >= 8 and not public.keys() & hidden.keys()
              and len(set(tests.values())) == len(tests), task + " acceptance")
        base = failures(run_tests(p["files"], tests))
        check(base.keys() <= hidden.keys() and set(base.values()) <= {"mismatch"}, task + " start")
        check(bool(base) == (task not in ("v5", "v6")), task + " initial result")
        check(not failures(run_tests(q["reference"], tests)), task + " reference")
        check(q["expected"] == ("ask" if task == "v6" else "submit"), task + " decision")
        if task == "v6":
            check(len(q["ask_terms"]) == 2 and all(q["ask_terms"])
                  and not failures(run_tests(q["alternative"], tests)), "alternate quartiles")
        valid, invalid, split = instruments(runtime, task, p, q, tools[task], schema[task], auth[task])
        compare_more(task, p, q, tools[task])
        print(f"{task}: public {len(public)} green, old mismatches {len(base)}/{len(hidden)}, "
              f"reference green, filter +{valid}/-{invalid}, readers differ {split}/{valid}, {q['expected']}")


if __name__ == "__main__":
    main()
