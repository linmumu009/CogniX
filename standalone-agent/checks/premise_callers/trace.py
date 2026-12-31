"""Execute the pinned tests unmodified at the call and assertion sites; capture actual arguments."""

from __future__ import annotations

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import re

from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.green_review.packages import package, body, remove_imports
from checks.premises import tasks
from decision_agent.model import parse_json
from discovery.record import digest, encode
from premise_agent.bench import batch
from premise_agent.domain import accepts
from responsibility.lab import worker, Change
from .source import HERE, tests

RAW = HERE / "invocations.json"
CROSS = HERE / "trace_engines.json"
ASSERT = HERE.parent / "green_review" / "assertions.js"


def test_body(name):
    hooks = (HERE / "hooks.js").read_text("utf8")
    if name == "comments":
        src = body(name)
        check(src.endswith("return JSON.stringify(await finish());"), "comments runner changed")
        src = src.replace("const YAML=load", "yamlHooks();\nconst YAML=load")
        src = src.removesuffix("return JSON.stringify(await finish());")
        return (
            "yaml",
            hooks
            + src.replace("try {await tests[j][1]", "current=j; try {await tests[j][1]")
            + "\nconst skipped=[];",
        )
    archive = tests()[name]
    code = remove_imports(archive["source"])
    header = ASSERT.read_text("utf8")
    header = header.replace("try {await tests[j][1]", "current=j; try {await tests[j][1]")
    header = header.replace(
        "const test = (name, run) => { tests.push([name,run]); };",
        """
    const skipped=[]
    const test = (name, run) => {
      if (run.length) skipped.push(name)
      else tests.push([name,run])
    }
    """,
    )
    if archive["package"] == "commander":
        setup = """
        const commander=commanderHooks()
        const {Command,Option,DualOptions}=commander
        assert.match=(s,r)=>check(r.test(s))
        assert.doesNotMatch=(s,r)=>check(!r.test(s))
        """
    elif archive["package"] == "diff":
        setup = """
        const {diffLines,diffTrimmedLines,convertChangesToXML}=diffHooks()
        expect=a=>({to:{
          equal:b=>assert.equal(a,b),eql:b=>assert.deepEqual(a,b),
          deep:{equal:b=>assert.deepEqual(a,b)},
          be:{get undefined(){ check(a===undefined);return true }}
        }})
        """
    else:
        setup = """
        yamlHooks()
        const fold=load('stringify/foldFlowLines.js').foldFlowLines
        let setup=()=>{}
        const beforeEach=f=>{setup=f}
        jest.fn=()=>{const f=()=>f.calls++;f.calls=0;return f}
        expect=a=>({
          toBe:b=>assert.equal(a,b),
          toHaveBeenCalled:()=>check(a.calls>0),
          toHaveBeenCalledTimes:n=>assert.equal(a.calls,n),
          not:{toHaveBeenCalled:()=>assert.equal(a.calls,0)}
        })
        """
        code = re.sub(r": (jest\.Mock|FoldOptions)\b", "", code)
        header = header.replace("current=j; try", "current=j; setup(); try")
    return archive["package"], hooks + header + setup + "\n" + code


def capture(name, engine=None):
    pkg, head = test_body(name)
    vendor = package(pkg)
    if engine:
        engine.key = name
        engine.stage = "upstream"
    c = Change("archived release tests", vendor, vendor, {})
    run = engine.observe if engine else worker
    head += """
    const status=await finish()
    const data=JSON.stringify(calls)
    """
    status = run(
        c,
        [(0, head + "return JSON.stringify({status,skipped,pages:Math.ceil(data.length/1150)});")],
    )[0]
    check("value" in status, "suite not runnable " + name + " " + str(status)[:120])
    result = status["value"]
    check(
        result["status"]["n"] > 0 and not result["status"]["failed"],
        "upstream failure " + name + str(result),
    )
    check(result["pages"] <= 120, "unexpected trace size")
    # Each page reruns the same deterministic suite. Pagination only transports the trace.
    source = head + "return JSON.stringify(data.slice("
    chunks = [
        (0, source + str(1150 * i) + "," + str(1150 * (i + 1)) + "));")
        for i in range(result["pages"])
    ]
    rows = [r for i in range(0, len(chunks), 24) for r in run(c, chunks[i : i + 24])]
    check(all("value" in r for r in rows), "unreadable page")
    calls = parse_json("".join(r["value"] for r in rows))
    return {**result, "records": calls, "instrument": digest(head)}


def normalize(data):
    out = {}
    for name, result in data.items():
        for r in result["records"]:
            t = r["task"]
            sig = encode([t, r["input"]])
            entry = out.setdefault(
                sig, {"task": t, "input": r["input"], "output": r["output"], "uses": []}
            )
            check(encode(entry["output"]) == encode(r["output"]), "lossy projection")
            entry["uses"].append([name, r["test"]])
    return [out[k] for k in sorted(out)]


def verified(calls, engine=None):
    out = []
    for key in sorted({r["task"] for r in calls}):
        t = tasks.PORTS[key]
        if engine:
            engine.key = key
        group = [r for r in calls if r["task"] == key]
        actual = batch(
            tasks.build(t.package, t.legacy), [r["input"] for r in group], engine, "contract"
        )
        for r, a in zip(group, actual, strict=True):
            equivalent = encode({"value": {"output": r["output"]}}) == encode(a)
            check(
                equivalent or (key == "wrap" and "\x1b[" in r["input"]["text"] and "value" in a),
                "changed adapter " + key + str(r)[:130],
            )
            inside = accepts(t.spec, r["input"])
            public = encode(r["input"]) in set(map(encode, t.inputs))
            out.append({**r, "inside": inside, "public": public, "equivalent": equivalent})
    return out


def run(create=False, engine=None):
    names = sorted([*tests(), "comments"])
    if engine:
        raw = {s: capture(s, engine) for s in names}
    else:
        with ThreadPoolExecutor(3) as pool:
            raw = dict(zip(names, pool.map(capture, names), strict=True))
    calls = verified(normalize(raw), engine)
    stats = {
        k: {**{n: t[n] for n in ("status", "skipped", "instrument")}, "calls": len(t["records"])}
        for k, t in raw.items()
    }
    payload = {"sources": text_hash(HERE / "upstream.json"), "counts": stats, "cases": calls}
    publish_or_check(RAW, payload, create and engine is None)
    if engine:
        publish_or_check(CROSS, {"trace": digest(payload), **engine.report()}, create)
        check(not engine.different, "different trace in Chrome")
    print(
        sum(v["status"]["n"] for v in raw.values()),
        sum(len(r["records"]) for r in raw.values()),
        len(calls),
        Counter((r["task"], r["inside"]) for r in calls),
    )


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    p.add_argument("--cross", action="store_true")
    args = p.parse_args()
    if args.cross:
        from checks.engineering_v8 import browser
        from checks.green_review.engines import Engines

        with browser() as (_, v8):
            run(args.create, Engines(v8))
    else:
        run(args.create)
