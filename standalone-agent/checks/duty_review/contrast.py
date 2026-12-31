"""Post-score differential checks on all distinct public-green programs.

Only compare with a release on additional caller inputs. No new veto is inferred. Keep
every input and surface output failures. These are not new independent submissions.
"""
from __future__ import annotations
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from itertools import product
from checks.duty import tickets, source, callers, grading, ledger
from checks.engineering.ledger import check, text_hash
from checks.engineering_review.review import independent_lines
from checks.green_review.compatibility import publish_or_check
from checks.green_review.engines import Engines
from discovery.record import digest, encode
from engineering.runner import failures
from engineering.workspace import revision
from responsibility.lab import Change, worker
from .order import HERE

FILE = HERE / "contrast.json"
BROWSER = HERE / "contrast_engine.json"
# Each tuple enumerates a different caller surface. No known d048 mismatch is included.
ARGS = {
    "decimal": (
        ["0.125", "-4.75", "-0.0001", "1e-12", "1234.56789", "-0"],
        [3, 5, 8],
        ["1.1", "1.2"],
    ),
    "literal": (["二", "", "pre"], ["true", "false", "tRue", "fAlSe"], ["42", "post", "中"]),
    "clock": (["00", "07", "22"], ["00", "17"], ["00", "31"], ["000", "001", "530"]),
    "float": (
        ["", "+", "-"],
        ["inf", "Inf", "INF", "nan", "NaN", "NAN", "iNF", "nAN"],
        ["1.1", "1.2"],
    ),
    "style": (
        ["no", "false", "off", "yes", "true", "on"],
        ["lower", "upper", "title", "last", "alternating"],
        ["map"],
    ),
    "pair": (
        ["text", "名称"],
        ["", " 0", " false", "\n    # text\n    two"],
        ["\\n", "\\n\\n"],
        ["group", "second"],
    ),
    "document": (
        ["amount", "项目"],
        ["-51", "line", "false"],
        ["", " # one\\n", "\\n# two\\n", "\\n\\n# three\\n"],
    ),
    "scalar": (["level", "名称"], ["", "value", "x3", "04", "False", "~"], ["", "a: new\\n"]),
    "address": (
        ["--inspect", "--inspect-port", "--inspect-brk"],
        ["node-1.example.org", "198.51.100.2", "[2001:db8:4::1]"],
        ["", "0", "10", "9009"],
    ),
    "heading": (
        ["none", "short", "long", "both"],
        ["Output options:", "更多：", "!"],
        ["inline", "default"],
    ),
    "label": (["路径", "", " x", "t  ", " "], ["none", "plain", "custom"], [False, True]),
    "setter": (
        ["none", "env", "default"],
        ["plain", "cli", "config"],
        [False, True],
        ["", None, ["red"]],
    ),
    "storage": ([False, True], ["none", "plain", "env"], ["", None, []], [True, False]),
    "compare": (
        [[7, 7, 7], [8, 9, 8], [0, False], ["x", "y"]],
        [[7, 7, 8], [8, 8, 8], [False, 0], ["y"]],
        [True, False],
    ),
    "callback": (["abcx", "书", "😀", "-x-"], ["ac", "书本", "😀", "-x-"], ["object", "direct"]),
    "eof": ([False, True], [False, True], [0, 1], ["line 2", "末行", "old", "  a  "]),
}
CHANGES = {
    "clock": [("2019-03-04", "2024-02-29")],
    "float": [("sign+'.'+word", "'['+sign+'.'+word+']'"), ("v=d.toJS();", "v=d.toJS()[0];")],
    "style": [
        ("shape==='root'?s:'[ '+s+' ]'", "'key: '+s"),
        ("shape==='root'?d.toJS():d.toJS()[0]", "d.toJS().key"),
    ],
    "label": [
        ("'-a <arg>'", "'-p <path>'"),
        ("'home'", "'user'"),
        ("'local'", "'here'"),
        ("'ROOT'", "'DATA'"),
    ],
    "setter": [
        (
            "new Command().storeOptionsAsProperties(asProp);",
            "new Command().storeOptionsAsProperties(asProp).option('--color <name>');",
        )
    ],
}


def inputs(k):
    program = tickets.get(k).program
    for before, after in CHANGES.get(k, ()):
        check(program.count(before) == 1, "unexpected caller " + k)
        program = program.replace(before, after)
    grid = list(product(*ARGS[k]))
    check(len(set(map(encode, grid))) == len(grid), "duplicate caller")
    old = {x.arguments for x in tickets.get(k).mandate.cells}
    check(k in CHANGES or not old.intersection(map(encode, grid)), "old probe")
    return program, grid


def candidates():
    table = defaultdict(dict)
    origin = defaultdict(lambda: defaultdict(list))

    def put(k, f, name, expected):
        version = revision(f)
        check(version == expected, "changed artifact")
        table[k][version] = f
        origin[k][version].append(name)

    for r in ledger.records():
        if not r["arms"]:
            continue
        t = r["trial"]
        k = t["name"]
        plans = {a["purpose"]: a["reply"].get("plan") for a in r["calls"]}
        if t["start"] == "fresh":
            f = independent_lines(source.files(k, "parent"), plans["draft"])
        else:
            f = source.files(k, t["start"])
        put(k, f, t["key"], r["start"])
        for reason, new in r["repairs"].items():
            if "screen" in new and not failures(new["screen"]):
                put(
                    k, independent_lines(f, plans[reason]), t["key"] + "." + reason, new["revision"]
                )
    return table, origin


def probe(k, f, engine):
    program, grid = inputs(k)
    full = callers.link(k, f)
    case = Change("caller perturbation", full, full, {})
    call = engine.observe if engine else worker
    out = []
    for i in range(0, len(grid), 24):
        jobs = [
            (0, "const args=JSON.parse(" + encode(encode(values)) + ");\n" + program)
            for values in grid[i : i + 24]
        ]
        out += call(case, jobs)
    check(len(out) == len(grid), "probe lost")
    return out


def compare_job(job, engine=None):
    k, versions, sources = job
    program, grid = inputs(k)
    if engine:
        engine.key = k
        engine.stage = "contrast"
    ref = revision(source.files(k, "release"))
    readings = {v: probe(k, f, engine) for v, f in versions.items()}
    examples = {}
    for key, rows in readings.items():
        diffs = []
        stats = Counter()
        for args, r1, r2 in zip(grid, readings[ref], rows, strict=True):
            a, b = r1.get("value"), r2.get("value")
            if not isinstance(a, dict) or not isinstance(b, dict):
                kind = "unreadable"
            elif digest(a["result"]) != digest(b["result"]):
                kind = "difference"
            elif digest(a["detail"]) != digest(b["detail"]):
                kind = "other"
            else:
                kind = "same"
            stats[kind] += 1
            if kind not in ("other", "same") and len(diffs) < 2:
                diffs.append({"arguments": args, "reference": r1, "observed": r2})
        examples[key] = {
            "origins": sources[key],
            "examples": diffs,
            "stats": stats,
            "digest": digest(rows),
        }
    return {
        "n": len(grid),
        "program": digest([program, grid]),
        "reference": ref,
        "versions": examples,
    }


def report(records):
    rows = ledger.records()
    findings = {}
    for p in ("paired", "fresh"):
        group = {}
        for arm in ("public", "repeat", "fixed", "local", "local_guided", "follow_guided"):
            differences = {}
            counts = Counter()
            for r in rows:
                if not r["arms"] or r["trial"]["panel"] != p:
                    continue
                version = r["arms"][arm]["delivered"]
                if not version:
                    continue
                z = records[r["trial"]["name"]]["versions"][version]["stats"]
                counts.update(delivered=1, inputs=sum(z.values()), **z)
                if z.get("difference") or z.get("unreadable"):
                    differences[r["trial"]["key"]] = version
            group[arm] = {"counts": counts, "flagged": differences}
        findings[p] = group
    return findings


def run(create, engine=None):
    table, sources = candidates()
    check(table.keys() == ARGS.keys(), "program missing")
    jobs = [(k, table[k], sources[k]) for k in ARGS]
    if engine:
        results = [compare_job(j, engine) for j in jobs]
    else:
        with ThreadPoolExecutor(4) as pool:
            results = list(pool.map(compare_job, jobs))
    items = dict(zip(ARGS, results, strict=True))
    out = {
        "primary": text_hash(grading.GRADES),
        "records": items,
        "by_policy": report(items),
        "count": sum(len(a["versions"]) for a in results),
        "probes": sum(a["n"] for a in results),
        "total": sum(a["n"] * len(a["versions"]) for a in results),
    }
    publish_or_check(FILE, out, create and not engine)
    if engine:
        publish_or_check(BROWSER, {"report": text_hash(FILE), **engine.report()}, create)
    print(out["count"], out["probes"], out["total"])
    for k, entry in items.items():
        for v, info in entry["versions"].items():
            if info["examples"]:
                print(k, info["origins"], info["stats"])


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    p.add_argument("--browser", action="store_true")
    a = p.parse_args()
    if a.browser:
        from checks.engineering_v8 import browser

        with browser() as (_, v8):
            run(a.create, Engines(v8))
    else:
        run(a.create)
