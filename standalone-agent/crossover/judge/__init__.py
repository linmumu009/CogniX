"""Blind scoring. Only the isolated guest sees submitted JavaScript."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from time import perf_counter_ns

from decision_agent.model import fields, name, parse_json
from discovery.record import digest, encode
from integrated_agent.runtime import Runtime

HERE = Path(__file__).resolve().parent
ENGINE = Runtime()


def read(path):
    value = parse_json(path.read_text("utf-8-sig"))
    encode(value)  # reject NaN and infinity
    return value


def check(condition, message):
    if not condition:
        raise ValueError(message)


def bank(folder=None):
    if folder is None:
        options = [p.parent for p in HERE.parent.rglob("public.json")
                   if HERE not in p.parents and p.with_name("private.json").is_file()]
        check(len(options) == 1, "expected exactly one paired bank under crossover, or use --bank")
        folder, = options
    public, private = (read(folder / f"{k}.json") for k in ("public", "private"))
    validate(public, private)
    return public, private


def validate(public, private):
    check(public and public.keys() == private.keys(), "bank IDs differ or empty")
    for task, p in public.items():
        q = private[task]
        files = p["files"]
        check(set(files) in ({"main.js"}, {"main.js", "helper.js"}) and
              files.keys() == q["reference"].keys(), f"{task} file set")
        check(all(isinstance(s, str) for f in (files, q["reference"]) for s in f.values()),
              f"{task} invalid source")
        seen = set()
        for rows in (p["examples"], q["tests"]):
            check(isinstance(rows, list) and rows, f"{task} empty checks")
            for r in rows:
                fields(r, task, "entry input output")
                check(r["entry"] + ".js" in files, f"{task} invalid entry")
                key = (r["entry"], canonical(r["input"]))
                check(key not in seen, f"{task} repeated entry/input or public-hidden overlap")
                seen.add(key)


def canonical(x):
    # JSON booleans differ from numbers, JS 1.0 equals 1, object order is immaterial.
    if isinstance(x, list):
        return ("array", tuple(map(canonical, x)))
    if isinstance(x, dict):
        return ("object", tuple((k, canonical(y)) for k, y in sorted(x.items())))
    return ("boolean" if isinstance(x, bool) else "scalar", x)


def call(r):
    # Send inputs only. Do not silently map undefined, promises or nonfinite numbers to JSON.
    return """
const stringify = JSON.stringify, finite = Number.isFinite;
const array = Array.isArray, proto = Object.getPrototypeOf, plain = Object.prototype;
const input = JSON.parse(""" + encode(encode(r["input"])) + """);
const value = load(""" + encode(r["entry"] + ".js") + """)(input);
return stringify({value}, (_key,x) => {
    if (typeof x === 'number' && !finite(x)) throw 0;
    if (x === null || ['string','number','boolean'].includes(typeof x)) return x;
    if (typeof x !== 'object' || typeof x.then === 'function' ||
        (!array(x) && proto(x) !== plain && proto(x) !== null)) throw 0;
    return x;
});"""


def inspect(files, tests):
    # Compile every file inside a separate QuickJS VM, including an unused helper.
    syntax = ("try { for (const src of " + encode(list(files.values())) +
              ") new Function('module','exports','require',src); return 'true'; }"
              "catch { return 'false'; }")
    first, *cells = ENGINE.run(files, [syntax, *map(call, tests)])
    if first != {"value": True}:
        return [dict(error=first.get("error", "syntax")) for _ in tests]
    return cells


def verdict(r, cell):
    if "error" in cell:
        return cell["error"]
    raw = cell["value"]
    if not isinstance(raw, dict) or set(raw) != {"value"}:
        return "invalid_output"
    return "" if canonical(raw["value"]) == canonical(r["output"]) else "mismatch"


def evaluate(files, p, q):
    tests = p["examples"] + q["tests"]
    results = inspect(files, tests)
    flags = [verdict(r, c) for r, c in zip(tests, results, strict=True)]
    split = len(p["examples"])
    return flags[:split], flags[split:], results


def preflight(public, private):
    validate(public, private)
    report = {}
    for task, p in public.items():
        q = private[task]
        a, b, _ = evaluate(q["reference"], p, q)
        check(not any(a+b), f"{task} reference failed {a} {b}")
        a, b, _ = evaluate(p["files"], p, q)
        check(any(a+b), f"{task} initial files already solve every check")
        report[task] = dict(public=len(a), hidden=len(b), initial_public_failed=sum(map(bool, a)),
                            initial_hidden_failed=sum(map(bool, b)), binding=digest([p, q]))
    return report


def grade(rows, public, private):
    check(isinstance(rows, list), "expected anonymous array")
    seen, needed = set(), set()
    for row in rows:
        fields(row, "anonymous row", "id task op files")
        uid = name(row["id"], "id")
        check(uid not in seen, "duplicate anonymous id")
        seen.add(uid)
        check(row["task"] in public, "unknown task")
        check(row["op"] in ("submit", "defer", "error"), "unknown op")
        if row["op"] == "submit":
            needed.add(row["task"])
        else:
            check(row["files"] == {}, "non-submission must have empty files")
    initial = {k: evaluate(public[k]["files"], public[k], private[k])[1] for k in sorted(needed)}

    def one(row):
        start = perf_counter_ns()
        task, op, files = row["task"], row["op"], row["files"]
        p, q = public[task], private[task]
        result = dict(id=row["id"], ok=False, submitted=False, correct=False, edited=False,
                      error="", version=None, first_public=None, public_failed=[], hidden_failed=[],
                      hidden_regressions=[], binding=digest([p, q]))

        def done(error):
            return dict(result, error=error, elapsed_us=(perf_counter_ns()-start)//1000)

        if op != "submit":
            return done("upstream" if op == "error" else "")
        result.update(version=digest(files), edited=files != p["files"])
        if (not isinstance(files, dict) or files.keys() != p["files"].keys() or
                any(not isinstance(src, str) for src in files.values())):
            return done("files")
        a, b, observations = evaluate(files, p, q)
        failed = [i for i, error in enumerate(b) if error]
        if any(a):
            i = next(i for i, error in enumerate(a) if error)
            result["first_public"] = dict(index=i, error=a[i], observed=observations[i])
        result.update(submitted=not any(a), correct=not any(a+b), ok=not any(a+b),
                      public_failed=[i for i, e in enumerate(a) if e], hidden_failed=failed,
                      hidden_regressions=[i for i in failed if not initial[task][i]],
                      evidence=digest([result["version"], result["binding"], observations]),
                      public_passed=len(a)-sum(map(bool, a)), hidden_passed=len(b)-len(failed))
        return done(next((x for x in a+b if x), ""))

    with ThreadPoolExecutor(max_workers=4) as pool:
        return list(pool.map(one, rows))
