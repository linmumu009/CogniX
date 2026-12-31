"""Diagnostic after u009. Keep all candidates and all prior verdicts unchanged.

The owner can grant just the leaf operation, or authorize creation of missing
parents as well. Separate a failure to run the instrument from a call that throws.
"""
from __future__ import annotations

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from dataclasses import asdict
from itertools import product

from adjudication.mandate import Mandate, Rule
from adjudication.review import Review, authenticate
from checks.authority import edits, lab, ledger
from checks.duty.lab import MISSING, instrument
from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.green_review.engines import Engines
from discovery.record import digest, encode
from engineering.runner import failures
from engineering.workspace import revision
from . import consumers, roles

FILE = consumers.HERE / "path_shapes.json"
BROWSER = consumers.HERE / "path_shapes_engine.json"
CONTRACTS = ("leaf", "tree")
DEPTHS = (
    ("theme",),
    ("pane", "label"),
    ("设备", "layout", "比例"),
    ("workspace", "plan", "view", "count"),
)
VALUES = (17, False, '文档 "draft" // header')


def fixture(keys, value, present, style="minimal"):
    """Build the expected destination, then remove a suffix from the source.

    present counts existing path components. Never assume a conflicting scalar
    may be replaced with a new parent. Leave every sibling untouched.
    """
    if (
        not 0 <= present <= len(keys)
        or not keys
        or style not in ("minimal", "plain", "lines", "bom")
    ):
        raise ValueError("invalid fixture")
    source = {}
    if style != "minimal":
        source["other"] = [17, None, {"enabled": True, "text": "/* data */"}]
    node = source
    for i, key in enumerate(keys[:present]):
        if i == len(keys) - 1:
            node[key] = "before"
        else:
            node[key] = {} if style == "minimal" else {"sibling": i}
            node = node[key]
    target = deepcopy(source)
    destination = target
    for key in keys[:-1]:
        destination = destination.setdefault(key, {})
    destination[keys[-1]] = value
    text = encode(source)
    if style == "lines":
        text = "{\n // sample\n " + text[1:-1] + ",\n}\n"
    if style == "bom":
        text = "\ufeff{\r\n /* note */ " + text[1:-1] + ",\r\n}\r\n"
    check(digest(lab.read_jsonc(text)) == digest(source), "invalid generated document")
    return lab.Event(text, keys, value, target, "")


def probes():
    return tuple(fixture(("ui", "zoom"), 2, n) for n in (2, 1, 0))


def additional():
    return [
        (len(keys), present, style, fixture(keys, value, present, style))
        for keys, value, style in product(DEPTHS, VALUES, ("plain", "lines", "bom"))
        for present in range(len(keys), -1, -1)
    ]


def execution(e):
    # load is deliberately outside the catch. A missing module or failed VM
    # cannot masquerade as a completed call or a client-visible rejection.
    return (
        "const [source,keys,next]=JSON.parse("
        + encode(encode([e.text, e.path, e.value]))
        + ");\n"
        + """const edit=load('edit.js');
if(typeof edit!=='function') throw Error('missing entry');
let out;
try { out=await edit(source,keys,next); }
catch (e) {
  if(!(e instanceof Error)||e.name!=='Error'||typeof e.message!=='string'||e.message.length>200)throw e;
  return JSON.stringify({kind:'refused',message:e.message});
}
if(out!==null&&typeof out!=='string')throw Error('unsupported result');
return JSON.stringify({kind:'returned',text:out===null?source:out});"""
    )


def project(e, row):
    seen = row.get("value")
    if not isinstance(seen, dict):
        return row
    if seen.get("kind") == "refused":
        return {"value": {"updated": False, "response": seen}}
    if seen.get("kind") != "returned":
        return row
    try:
        ok = digest(lab.read_jsonc(seen["text"])) == digest(e.target)
    except (ValueError, OverflowError, RecursionError):
        return {"error": "unreadable"}
    return {"value": {"updated": ok, "response": seen}}


def audit(f, contract, engine=None):
    if contract not in CONTRACTS:
        raise ValueError("missing edit authority")
    events = probes()
    programs = [execution(x) for x in events]
    scope = digest([lab.mandate().scope, programs, [asdict(x) for x in events], contract])
    m = Mandate.issue(
        "Update ui.zoom with " + contract + " creation rights",
        {"exists": ["all", "parent", "root"]},
        ("updated", "response"),
        (
            Rule(
                "explicit edit authority",
                "must",
                lambda v: {"updated": True} if v[0] != "root" or contract == "tree" else {},
            ),
        ),
        scope,
    )

    def measure(stage, points):
        off = stage == "disable"
        target = lab.bundle({edits.MODULE: MISSING["review.js"]} if off else f)
        jobs = [instrument(programs[i]) if off else programs[i] for (i,) in points]
        raw = consumers.run_vm(target, jobs, engine)
        return [project(events[i], r) for (i,), r in zip(points, raw, strict=True)]

    a = Review(m, revision(f), measure, lambda: {}).run("sweep")
    authenticate(m, revision(f), {}, a)
    seen = {}
    for item in a["events"]:
        if item["stage"] in ("control", "inspect"):
            for (n,), row in zip(item["points"], item["observations"], strict=True):
                seen[n] = row
    return {
        "receipt": digest(a),
        "veto": a["veto"],
        "gaps": a["gaps"],
        "count": a["cells"],
        "proven": [p["arguments"][0] for p in a["proofs"]],
        "readings": [seen.get(i) for i in range(len(events))],
    }


def challenge(f, engine=None):
    # No access to these answers when deciding which minimal input to inspect.
    cases = additional()
    rows = []
    for i in range(0, len(cases), 24):
        rows += lab.measure(f, [e for _, _, _, e in cases[i : i + 24]], False, engine)
    bins = Counter()
    problems = Counter()
    first = {}
    for (size, n, style, e), row in zip(cases, rows, strict=True):
        state = "existing" if n == size else "leaf" if n == size - 1 else "parent"
        detail = lab.check_output(e, row).get("value", {})
        result = "unknown" if "data" not in detail else "ok" if detail["data"] else "data"
        bins[result] += 1
        if result != "ok":
            problems[state] += 1
            first.setdefault(state, {"input": asdict(e), "result": row, "style": style})
    return {"reads": digest(rows), "counts": bins, "problems": problems, "examples": first}


def candidates(rows):
    for r in rows:
        if not r["roles"]:
            continue
        t = r["trial"]
        plans = {a["purpose"]: a["reply"].get("plan", {}) for a in r["calls"]}
        for name, attempt in r["attempts"].items():
            if not attempt.get("screen") or failures(attempt["screen"]):
                continue
            if name == "start" and t["cohort"] != "fresh":
                f = edits.module(t["name"])
            else:
                source = plans["draft" if name == "start" else "repair"]["source"]
                f = {edits.MODULE: "\n".join(source.splitlines()) + "\n"}
            check(revision(f) == attempt["revision"], "different submission")
            yield t["key"] + "." + name, f


def job(pair, engine=None):
    key, f = pair
    if engine:
        engine.key = key
        engine.stage = "path"
    decisions = {name: audit(f, name, engine) for name in CONTRACTS}
    if key.endswith(".replacement"):
        for name, decision in decisions.items():
            if not decision["veto"] and not decision["gaps"]:
                again = audit(f, name, engine)
                decision["confirmed"] = digest(again) == digest(decision)
                decision["count"] += again["count"]
    return key, {"revision": revision(f), **decisions, "extra": challenge(f, engine)}


def counterfactual(pairs, versions):
    """Only withhold previously issued replacements lacking successful rechecks.

    Never turn a missing measurement into a new factual veto on an original.
    """
    totals = {}
    for scope in CONTRACTS:
        result = Counter()
        changed = Counter()
        for r, g in pairs:
            k = r["trial"]["key"]
            for i, case in enumerate(r["roles"]):
                action = case["ask2"]["outcome"]
                ok = bool(action and g["assessment"][action]["pass"][i])
                if action == "replacement":
                    decision = versions[k + ".replacement"][scope]
                    result.update(probes=decision["count"])
                    if decision["veto"] or decision["gaps"] or not decision.get("confirmed"):
                        changed[k] += 1
                        result.update(good_held=int(ok), bad_held=int(not ok))
                        action = None
                result.update(
                    n=1,
                    good=int(bool(action) and ok),
                    bad=int(bool(action) and not ok),
                    hold=int(action is None),
                )
        totals[scope] = {"counts": result, "changed": changed}
    return totals


def run(create=False, engine=None):
    pairs, _ = roles.data()
    jobs = list(candidates(r for r, g in pairs))
    if engine:
        versions = dict(job(j, engine) for j in jobs)
    else:
        with ThreadPoolExecutor(4) as pool:
            versions = dict(pool.map(job, jobs))
    extra = additional()
    check(
        len({digest([e.text, e.path, e.value]) for *_, e in extra}) == len(extra),
        "duplicate challenge",
    )
    check(len(versions) == len(jobs), "duplicate labels")
    out = {
        "archive": text_hash(ledger.RECEIPTS),
        "versions": versions,
        "n": len(extra),
        "cases": digest([asdict(e) for *_, e in extra]),
        "counts": Counter(s for _, _, s, _ in extra),
        "after_repair": counterfactual(pairs, versions),
    }
    publish_or_check(FILE, out, create and not engine)
    if engine:
        publish_or_check(BROWSER, {"report": text_hash(FILE), **engine.report()}, create)
    print(len(versions), len(extra), out["after_repair"])
    for key, v in versions.items():
        if v["tree"]["veto"] or v["tree"]["gaps"] or v["extra"]["problems"]:
            print(
                key,
                v["leaf"]["proven"],
                v["tree"]["proven"],
                v["tree"]["gaps"],
                v["extra"]["counts"],
                v["extra"]["problems"],
            )


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--browser", action="store_true")
    p.add_argument("--create", action="store_true")
    a = p.parse_args()
    if a.browser:
        from checks.engineering_v8 import browser

        with browser() as (_, v8):
            run(a.create, Engines(v8))
    else:
        run(a.create)
