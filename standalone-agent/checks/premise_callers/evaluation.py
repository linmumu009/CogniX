"""Additional release-client checks. These do not retroactively change an earlier mandate."""

from __future__ import annotations

from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache

from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.premises import grading, ledger
from checks.premise_review import evidence, rotation
from decision_agent.model import parse_json
from discovery.record import encode, digest
from premise_agent.bench import batch, compare, MODULE
from scope_agent.decision import Charter, Check, Reply, clarify
from .trace import RAW
from .source import HERE

REPORT = HERE / "results.json"
CROSS = HERE / "results_engines.json"
WORLDS = (
    ("recorded",),
    ("recorded", "schema"),
    ("recorded", "outside"),
    ("recorded", "schema", "outside"),
)
QUESTIONS = (
    Check("support unobserved typed calls", 0b1010),
    Check("support extended caller invocations", 0b1100),
)
ACTIONS = {"literal": 0, "abstain": 0, "one": 1, "active": 2, "exhaustive": 2, "unanswered": 2}


@lru_cache(None)
def population():
    by = defaultdict(list)
    for i, c in enumerate(parse_json(RAW.read_text("utf8"))["cases"]):
        by[c["task"]].append({**c, "i": i})
    return by


def observed_cases(args, engine=None):
    key, rows = args
    cases = population()[key]
    if engine:
        engine.key = key
    programs = {}
    result = {}
    for r in rows:
        for k, source in evidence.editions(r).items():
            programs.setdefault(digest(source), source)
    for h, s in programs.items():
        out = batch({MODULE: s}, [c["input"] for c in cases], engine, "external")
        states = [
            compare({"value": {"output": c["output"]}}, y) for c, y in zip(cases, out, strict=True)
        ]
        check("unknown" not in states, "unavailable external observation")
        # Confirm each discrepancy again in a fresh runtime.
        wrong = [i for i, v in enumerate(states) if v == "different"]
        if wrong:
            again = batch({MODULE: s}, [cases[i]["input"] for i in wrong], engine, "repeat")
            check(encode(again) == encode([out[i] for i in wrong]), "unstable caller observation")
        result[h] = {"outputs": digest(out), "different": [cases[i]["i"] for i in wrong]}
    return key, result


def portfolios(row):
    """Inputs only. No answers or private contract information participate in selection."""
    name = row["trial"]["task"]
    s, suggestions = evidence.initial_search(row, evidence.editions(row)["start"])
    rank = rotation.intervention(s, suggestions, 0)
    real = sorted(
        [c for c in population()[name] if not c["public"]],
        key=lambda c: (not c["inside"], digest(["order", c["input"]])),
    )

    def blend(a, b):
        chosen = {}
        for p in [*a, *b]:
            chosen.setdefault(encode(p["input"]), p["input"])
            if len(chosen) == 6:
                break
        check(len(chosen) == 6, "short portfolio")
        return list(chosen.values())

    return {
        "fixed": blend([], rank["fixed"]),
        "joint": blend([], rank["joint"]),
        "caller": blend(real, rank["fixed"]),
        "mix": blend(real[:3], rank["local"]),
    }


def consult(problems, role, policy, material):
    if policy == "literal":
        return {"verdict": "veto" if problems else "no_veto", "veto": bool(problems), "spent": 0}
    charter = Charter("client-extension simulation", material, WORLDS, QUESTIONS, True)

    def answer(scope, name):
        q = next(q for q in QUESTIONS if q.name == name)
        yes = bool(q.rejects & (1 << role)) if policy != "unanswered" else None
        return Reply(scope, name, yes, yes, True, False)

    return clarify(
        charter,
        problems,
        material,
        answer,
        ACTIONS[policy],
        "all" if policy == "exhaustive" else "decision",
    )


def matrix(row, measure, scores, group):
    k = row["trial"]["key"]
    name = row["trial"]["task"]
    versions = evidence.editions(row)
    ids = group["versions"][k]
    original = group["observations"][ids["start"]]
    check(not original["unknown"], "unverified initial readings")
    real = {encode(c["input"]): c for c in population()[name]}

    def failures(stage):
        return set(measure[digest(versions[stage])]["different"])

    wrong = failures("start")
    inside = {c["i"] for c in real.values() if c["inside"]}
    known = {encode(p): i for i, p in enumerate(group["inputs"])}
    all_errors = set(original["errors"])
    actual = {
        "recorded": bool(wrong & inside),
        "schema": bool(all_errors or scores["versions"]["start"]["failures"]),
        "outside": bool(wrong - inside),
    }
    flags = [any(actual[f] for f in w) for w in WORLDS]
    paths = {}
    for arm, s in scores["paths"].items():
        chosen = s["version"]
        if chosen is None:
            paths[arm] = {"inside": "hold", "upstream": "hold", "union": "hold", "violations": []}
            continue
        failures_seen = failures(chosen)
        paths[arm] = {
            "inside": "miss" if failures_seen & inside or s["outcome"] == "miss" else "good",
            "upstream": "miss" if failures_seen else "good",
            "union": "miss" if failures_seen or s["outcome"] == "miss" else "good",
            "violations": sorted(failures_seen),
        }
    tests = {}
    for policy, pts in portfolios(row).items():
        observed = {}
        for point in pts:
            token = encode(point)
            if token in real:
                rec = real[token]
                if rec["i"] in wrong:
                    observed["recorded" if rec["inside"] else "outside"] = digest(point)
                if token in known:
                    check(
                        rec["inside"] and ((known[token] in all_errors) == (rec["i"] in wrong)),
                        "ambiguous use",
                    )
            elif known[token] in all_errors:
                observed["schema"] = digest(point)
        trace = []
        for role, world in enumerate(WORLDS):
            eligible = any(z in world for z in observed)
            check(not eligible or flags[role], "incomplete census")
            opts = {}
            for action in ACTIONS:
                r = consult(observed, role, action, digest([k, ids["start"], pts]))
                if action in ("active", "exhaustive"):
                    check(
                        r["veto"] == eligible and r["verdict"] in ("veto", "no_veto"),
                        "failed scope selection",
                    )
                opts[action] = [r["verdict"], r["spent"]]
            trace.append({"eligible": eligible, "bad": flags[role], "decisions": opts})
        tests[policy] = {"selected": list(map(digest, pts)), "observed": observed, "worlds": trace}
    return {"stage": actual, "paths": paths, "test": tests}


def tabulate(rows):
    delivery = defaultdict(lambda: defaultdict(Counter))
    audit = defaultdict(lambda: defaultdict(Counter))
    for d in rows:
        for arm, info in d["paths"].items():
            for key in ("inside", "upstream", "union"):
                delivery[key][arm].update([info[key]])
        for search, group in d["test"].items():
            for w in group["worlds"]:
                for k, (verdict, cost) in w["decisions"].items():
                    stop = verdict == "veto"
                    audit[search][k].update(
                        n=1,
                        bad=int(w["bad"]),
                        asked=cost,
                        veto=int(stop),
                        invalid=int(stop and not w["eligible"]),
                        false_block=int(stop and not w["bad"]),
                        unresolved=int(verdict not in ("veto", "no_veto")),
                        escapes=int(w["bad"] and not stop),
                    )
    return {"delivery": delivery, "scope": audit}


def run(create=False, engine=None):
    rows = ledger.records()
    groups = evidence.read()
    cases = population()
    scores = parse_json(grading.REPORT.read_text("utf8"))
    args = [a for a in evidence.task_rows(rows) if a[0] in cases]
    if engine:
        measures = dict(observed_cases(a, engine) for a in args)
    else:
        with ThreadPoolExecutor(4) as pool:
            measures = dict(pool.map(observed_cases, args))
    details = {
        key: matrix(r, measures[r["trial"]["task"]], scores[key], groups[r["trial"]["task"]])
        for key, r in evidence.starts(rows).items()
        if r["trial"]["task"] in cases
    }
    stats = tabulate(details.values())
    payload = {
        "matrix": text_hash(evidence.MATRIX),
        "external": text_hash(RAW),
        "scores": text_hash(grading.REPORT),
        "measure": measures,
        "detail": details,
        "totals": stats,
    }
    publish_or_check(REPORT, payload, create and engine is None)
    if engine:
        publish_or_check(CROSS, {"report": digest(payload), **engine.report()}, create)
        check(not engine.different, "external observation changed")
    print(len(details), encode(stats["delivery"]))
    for k, m in stats["scope"].items():
        print(k, "literal", dict(m["literal"]), "active", dict(m["active"]))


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
