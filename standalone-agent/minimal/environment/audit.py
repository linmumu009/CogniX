"""Replay only sealed files in disposable QuickJS guests. Never run submissions in Node."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from crossover.__main__ import BATCH, locked, reconstruct
from crossover.judge import ENGINE, bank, call, check, verdict
from crossover.judge.portability import GUEST, HOOK, MARK, run
from crossover.supplement import extended
from discovery.record import digest, encode, load

# Record the key before './' stripping, fallback, cache lookup, rejection or a caught exception.
START = "function load(key) {"
check(GUEST.count(START) == 1, "loader drift")
TRACE = GUEST.replace(START, START + " record(typeof key==='string'?key:null);")


def trace(files, tests, compatible):
    body = TRACE.replace(MARK, HOOK + MARK) if compatible else TRACE
    start = (
        "const keys=[], record=keys.push.bind(keys), dump=JSON.stringify, parse=JSON.parse;"
        "let hit=0;const suffix=true;" + body + "\nconst src=parse(" + encode(encode(files)) + ");"
    )
    jobs = [
        start
        + "let out; try {out={value:parse(await guest(src,"
        + encode(call(r))
        + "))};} catch {out={error:'exception'};} return dump([out,keys]);"
        for r in tests
    ]
    for test, item in zip(tests, ENGINE.run(files, jobs), strict=True):
        check("value" in item, "incomplete trace, not a zero count")
        obs, keys = item["value"]
        check(keys and keys[0] == test["entry"] + ".js", "entry not observed")
        yield obs, keys[1:]  # Exclude only the harness entry, never a candidate's bare lookup.


def controls():
    ref = {r["request"]: r for r in load(HERE / "results.json")["rows"] if r["project"] == "pair"}
    files = {
        "main.js": "module.exports=k=>{try{return require(k)(5)}catch{return 'miss'}}",
        "helper.js": "module.exports=x=>x+7",
    }
    tests = [
        dict(entry="main", input=s) for s in ("./helper.js", "./helper", "helper.js", "./absent")
    ]
    for compat in (False, True):
        for t, (obs, keys) in zip(tests, trace(files, tests, compat), strict=True):
            case = ref[t["input"]]
            field = "compatible" if compat else "original"
            check(
                keys == [t["input"]] and obs["value"]["value"] == case["observed"][field],
                "synthetic control failed",
            )


def audit():
    controls()
    rows, _ = reconstruct(locked(), load(BATCH / "records.json"))
    public, private = bank()
    _, extra = extended()

    def index(name):
        return {r["id"]: r for r in load(BATCH / name)}

    grades, previous = index("grades.json"), index("compatible-extra.json")
    stress = {r["id"]: r for r in load(BATCH / "secondary.json")["stress"]["rows"]}
    submissions = [r for r in rows if r["op"] == "submit"]
    check(len(submissions) == len(previous) == 106, "incomplete population")

    def replay(row):
        k, uid, files = row["task"], row["id"], row["files"]
        p, q = public[k], private[k]
        g, c = grades[uid], previous[uid]
        check(
            files.keys() == p["files"].keys() and digest(files) == g["version"] == c["version"],
            "file drift",
        )
        a, b = p["examples"], q["tests"]
        tests = a + b + extra.get(k, {}).get("tests", [])
        n = len(a) + len(b)
        check(digest(tests) == c["bank"] and c["combined"], "changed checks")
        groups = ["public"] * len(a) + ["hidden"] * len(b) + ["extra"] * (len(tests) - n)
        tally = Counter(submissions=1, paired=int(len(files) == 2))
        tally["extensionless twin"] += any(f + ".js" in files for f in files)
        strict_calls = []
        strict_raw = []
        for mode in ("original", "compatible"):
            compat = mode == "compatible"
            raw = run(files, tests, True) if compat else ENGINE.run(files, list(map(call, tests)))
            if not compat:
                check(
                    digest([g["version"], g["binding"], raw[:n]]) == g["evidence"], "original drift"
                )
            bad = [i for i, (t, x) in enumerate(zip(tests, raw, strict=True)) if verdict(t, x)]
            expected = g["public_failed"] + [len(a) + i for i in g["hidden_failed"]]
            expected += [n + i for i in stress.get(uid, {}).get("extra_failed", [])]
            check(bad == ([] if compat else expected), "archive disagreement")
            used = set()
            for i, (group, ref, (obs, keys)) in enumerate(
                zip(groups, raw, trace(files, tests, compat), strict=True)
            ):
                check(encode(ref) == encode(obs), "instrumentation changed observation")
                if compat:
                    check(keys == strict_calls[i], "different raw imports between modes")
                    if encode(ref) != encode(strict_raw[i]):
                        tally["changed output " + str(keys)] += 1
                        tally["exception to pass"] += strict_raw[i] == {
                            "error": "exception"
                        } and not verdict(tests[i], ref)
                else:
                    strict_calls.append(keys)
                    strict_raw.append(ref)
                tally[mode + " " + group + " checks"] += 1
                tally[mode + " " + group + " with import"] += bool(keys)
                for key in keys:
                    tally[mode + " " + group + " calls " + str(key)] += 1
                used.update(keys)
        actual = used
        for key in actual:
            tally["submissions " + str(key)] += 1
        tally["no observed import"] += not actual
        tally["paired no observed import"] += not actual and len(files) == 2
        literals = {
            s
            for src in files.values()
            for s in re.findall(r"""\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)""", src)
        }
        tally["require tokens"] += sum(len(re.findall(r"\brequire\b", s)) for s in files.values())
        tally["literal absent from trace"] += len(literals - actual)
        tally["trace absent from literals"] += len(actual - literals)
        return tally

    total = Counter()
    with ThreadPoolExecutor(4) as pool:
        for result in pool.map(replay, submissions):
            total.update(result)
    print(encode(dict(total)))


if __name__ == "__main__":
    audit()
