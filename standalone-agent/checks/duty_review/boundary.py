"""Post-score investigation of d048. No pressure case can change the reported release.

Separate a prior equality constraint in the test harness from an actual API condition.
Evidence about otherwise unrepresented inputs can redirect research. The extension of
release authority, where simulated, is explicit and does not follow from novelty.
"""
from __future__ import annotations
from collections import Counter
from functools import lru_cache
from itertools import product
from adjudication.mandate import Mandate, Rule
from adjudication.review import Review, authenticate
from checks.duty import source, callers, tickets, downstream, lab, grading, ledger
from checks.engineering.ledger import check, text_hash
from checks.engineering_review.review import independent_lines
from checks.green_review.compatibility import publish_or_check
from checks.green_review.engines import Engines
from checks.green_review.source import read_upstream
from decision_agent.model import parse_json
from discovery.record import digest
from engineering.runner import run_tests
from engineering.workspace import revision
from responsibility.lab import Change, worker
from .order import HERE

PAST = HERE / "eof_before.json"
REPLAY = HERE / "boundary.json"
BROWSER = HERE / "boundary_engine.json"
AXES = {
    "claim": [True, False],
    "target": [True, False],
    "fuzz": [0, 1],
    "last": ["red", "yellow", "b"],
    "mismatch": [False, True],
}


def archive():
    item = source.snapshots()["eof"]
    commit = item["refs"]["parent"]
    data = {"parent": commit, "url": item["url"], "parts": {}}
    for k, file, lo, hi in (
        ("tests", item["after"]["path"], 1495, 1553),
        ("notes", item["path"], 44, 48),
        ("manual", "README.md", 119, 129),
    ):
        full = read_upstream("diff", commit, file)
        excerpt = "\n".join(full.splitlines()[lo - 1 : hi])
        data["parts"][k] = {
            "path": file,
            "from": lo,
            "to": hi,
            "content": excerpt,
            "full": digest(full),
        }
    return data


@lru_cache(None)
def driver():
    # The same flag used to control two occurrences. Only decouple the physical file.
    t = tickets.get("eof")
    token = "(beforeLF?'\\n':'')"
    check(t.program.count(token) == 1, "unexpected driver")
    return t.program.replace(token, "((beforeLF!==args[4])?'\\n':'')")


def required(x, power):
    claim, target, fuzz, last, changed = x
    if not changed:
        return {"result": "top\n" + last + ("\n" if target else "")}
    # Explicit owner assumption for this scenario. Parent tests assert it for a single
    # marker. Their extrapolation to both markers is precisely the issue under review.
    if not fuzz and (power == "all" or (power == "declared" and not claim)):
        return {"result": False}
    return {}


@lru_cache(None)
def scope(power):
    check(power in ("none", "declared", "all"), "unknown authority")
    note = {
        "none": "Only inputs matching the patch.",
        "declared": "Also reject, in strict mode, a source LF where the deleted line says there is none.",
        "all": "Also reject any raw mismatch in strict mode.",
    }[power]
    return Mandate.issue(
        note,
        AXES,
        ("result", "detail"),
        (Rule("counterfactual " + power, "must", lambda x: required(x, power)),),
        digest([driver(), text_hash(PAST), revision(callers.imports("eof"))]),
    )


def inputs(f, points, stage, engine):
    disabled = stage == "disable"
    modules = callers.link("eof", lab.MISSING if disabled else f)
    outer = Change("decoupled source", modules, modules, {})

    def code(p):
        body = "const args=" + scope("none").find(p).arguments + ";\n" + driver()
        return lab.instrument(body) if disabled else body

    run = engine.observe if engine else worker
    return [
        r
        for b in range(0, len(points), 24)
        for r in run(outer, [(0, code(p)) for p in points[b : b + 24]])
    ]


def run_case(f, engine=None):
    old = parse_json(PAST.read_text("utf8"))["parts"]["tests"]["content"]
    prefix = callers.prelude("eof") + (source.HERE / "assert.js").read_text("utf8")
    past = prefix + old + "\nreturn confirmed(4);"
    extension = downstream.suite("eof")
    # Execute each post-fix assertion separately, retaining the original shared diff.
    front, tests = extension.split("      it(", 1)
    parts = ("      it(" + tests).split("      it(")[1:]
    check(len(parts) == 4, "different test suite")
    standalone = {
        str(i + 1): front
        + "      it("
        + s.split("\n      });")[0]
        + "\n      });\n});\n}\nreturn confirmed(1);"
        for i, s in enumerate(parts)
    }
    js = engine.cases if engine else run_tests
    verdict = js(callers.link("eof", f), {"prior": past, "later": extension, **standalone})
    check(all(x in ("pass", "mismatch") for x in verdict.values()), "assertion adaptation error")
    check(
        (verdict["later"] == "pass") == all(verdict[k] == "pass" for k in standalone),
        "inconsistent decomposition",
    )
    grid = {}
    for split in (False, True):
        pts = [c.point for c in scope("none").cells if bool(c.point[-1]) == split]
        seen = inputs(f, pts, "grid", engine)
        check(all("value" in r for r in seen), "unreadable input")
        grid["different" if split else "matched"] = seen
        if not split:
            original = lab.batches("eof", f, [x[:-1] for x in pts], engine=engine)
            check(original == seen, "intervention changed the original suite")
    results = {}

    def inspect(stage, points):
        return inputs(f, points, stage, engine)

    for power, arm in product(("none", "declared", "all"), ("local", "sweep")):
        m = scope(power)
        q = Review(m, revision(f), inspect, lambda: {}).run(arm)
        authenticate(m, revision(f), {}, q)
        results[power + "_" + arm] = {
            k: q[k] for k in ("veto", "inputs", "residual", "cells", "gaps", "stop")
        }
        results[power + "_" + arm]["first"] = q["proofs"][:1]
    return {"revision": revision(f), "history": verdict, "decisions": results}, grid


def candidates():
    row = next(r for r in ledger.records() if r["trial"]["key"] == "d048")
    assert_key = row["arms"]["local_guided"]
    base = source.files("eof", "parent")
    c = next(a for a in row["calls"] if a["purpose"] == assert_key["requests"][-1])
    proposed = independent_lines(base, c["reply"]["plan"])
    check(assert_key["delivered"] == revision(proposed), "not the released patch")
    return {"start": base, "paid": proposed, "upstream": source.files("eof", "release")}


def evaluate(engine=None):
    reports = {}
    views = {}
    for name, f in candidates().items():
        if engine:
            engine.key = "d048." + name
            engine.stage = "separation"
        reports[name], views[name] = run_case(f, engine)
    counts = Counter()
    examples = []
    for category, split in (("matched", False), ("different", True)):
        pts = [c for c in scope("none").cells if bool(c.point[-1]) == split]
        obs = [d[category] for d in views.values()]
        for c, parent, paid, upstream in zip(pts, *obs, strict=True):
            counts[category] += 1
            if paid != upstream:
                counts[category + "_disagreement"] += 1
                examples.append(
                    {
                        "args": parse_json(c.arguments),
                        "outcomes": [x["value"]["result"] for x in (parent, paid, upstream)],
                    }
                )
    check(views["paid"]["matched"] == views["upstream"]["matched"], "old tests distinguish them")
    check(counts["different_disagreement"] > 0, "separation failed")
    return {
        "prior": text_hash(PAST),
        "archive": text_hash(ledger.RECEIPTS),
        "grades": text_hash(grading.GRADES),
        "reports": reports,
        "observations": digest(views),
        "counts": counts,
        "differences": examples,
    }


def run(create=False, engine=None):
    r = evaluate(engine)
    publish_or_check(REPLAY, r, create and not engine)
    if engine:
        publish_or_check(BROWSER, {"report": text_hash(REPLAY), **engine.report()}, create)
    print(r["counts"], r["differences"][:1])
    for k, z in r["reports"].items():
        print(k, z["history"], [a for a, b in z["decisions"].items() if b["veto"]])


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    p.add_argument("--browser", action="store_true")
    p.add_argument("--source", action="store_true")
    a = p.parse_args()
    if a.source:
        publish_or_check(PAST, archive(), a.create)
    elif a.browser:
        from checks.engineering_v8 import browser

        with browser() as (_, v8):
            run(a.create, Engines(v8))
    else:
        run(a.create)
