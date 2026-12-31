"""Measure every declared combination only after all proposals and decisions have closed."""

from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor

from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.premises.grading import usage
from checks.premise_paths.grading import decide
from decision_agent.model import parse_json
from discovery.record import digest, encode
from premise_agent.bench import batch, compare, MODULE
from . import campaign, ledger
from .catalog import HERE, PORTS, REFERENCE, domain

OUTPUT = HERE / "results.json"
CROSS = HERE / "engines.json"
ENDS = ("retained", "fixed", "local", "cover", "neighborhood")


def classify(start, latest):
    """Fail closed on any unknown. Unknown points never count as novel regressions."""
    prior = set(start["errors"])
    final = set(latest["errors"])
    unknown = set(start["unknown"]) | set(latest["unknown"])
    return dict(
        fixed=sorted((prior - final) - unknown),
        introduced=sorted((final - prior) - unknown),
        persistent=sorted((prior & final) - unknown),
        unresolved=sorted(unknown),
    )


def observations(row):
    for first, v in row["review"].items():
        yield "start", first, v
    for first, p in row["paths"].items():
        for name, v in p["steps"].get("follow", {}).items():
            yield first, name, v


def check_readings(row, versions, positions):
    seen = set()
    hits = {}
    for k, name, v in observations(row):
        measured = [positions[encode(x["input"])] for x in v["measurements"]]
        check(len(set(measured)) == len(measured) <= 6 and len(measured) in (3, 6), "wrong budget")
        seen.update(measured)
        for i, r in zip(measured, v["measurements"], strict=True):
            a = versions[k]
            actual = "unknown" if i in a["unknown"] else "different" if i in a["errors"] else "same"
            check(actual == r["state"], "readings diverged")
        if v["proof"]:
            i = measured[v["index"]]
            check(i in versions[k]["errors"], "veto without error")
            hits[k + "." + name] = i
            if k != "start":
                known = (
                    "different"
                    if i in versions["start"]["errors"]
                    else ("unknown" if i in versions["start"]["unknown"] else "same")
                )
                check(v["prior"]["state"] == known, "misattributed old program")
    return sorted(seen), hits


def status(code, versions, skip=()):
    if code is None:
        return "hold"
    v = versions[code]
    return "miss" if (set(v["errors"]) | set(v["unknown"])) - set(skip) else "good"


def score(row, versions, excluded, start, end):
    if start == "public":
        action = "keep"
        work = {"cells": 0}
        consulted = 0
        paid = []
        probes = 0
        cells = 0
    else:
        paid = []
        first = row["review"][start]
        work = row["paths"][start]
        action = (
            decide(work, end)
            if end != "retained"
            else {"keep": "keep", "eligible": "replace"}.get(work["reason"], "hold")
        )
        probes = len(first["measurements"])
        cells = first["cells"] + work["cells"]
        if work["reason"] == "eligible" and end != "retained":
            f = work["steps"]["follow"][end]
            probes += len(f["measurements"])
            cells += f["cells"]
        consulted = int(first["consulted"])
        if consulted:
            paid.append(row["calls"][row["uses"]["proposal"]])
        if start + ".repair" in row["uses"]:
            paid.append(row["calls"][row["uses"][start + ".repair"]])
    code = {"keep": "start", "replace": start, "hold": None}[action]
    state = status(code, versions)
    return dict(
        action=action,
        state=state,
        outside=status(code, versions, excluded),
        saved=int(state == "good" and status("start", versions) == "miss"),
        regressed=int(state != "good" and status("start", versions) == "good"),
        consulted=consulted,
        probes=probes,
        cells=cells,
        **usage(paid)
    )


def grade(arg, engine=None):
    trial, row, ref = arg
    codes = campaign.replay(trial, row, engine)
    if not row["paths"]:
        return dict(screened=row["initial"]["draft"] if not codes else "public", arms={})
    spec = PORTS[trial.task]
    points = domain(spec.spec)
    index = {encode(x): i for i, x in enumerate(points)}
    shown = [index[encode(x)] for x in spec.inputs]
    expected = batch(campaign.task(trial, engine).spec_runner, points, engine, "grid.reference")
    check(digest(points) == ref["order"] and digest(expected) == ref["results"], "different oracle")
    versions = {}
    cached = {}
    for k, code in codes.items():
        codeid = digest(code)
        if codeid not in cached:
            results = batch({MODULE: code}, points, engine, "grid.candidate")
            states = [compare(x, y) for x, y in zip(expected, results, strict=True)]
            cached[codeid] = dict(
                code=codeid,
                results=digest(results),
                errors=[i for i, s in enumerate(states) if s == "different"],
                unknown=[i for i, s in enumerate(states) if s == "unknown"],
            )
        versions[k] = cached[codeid]
    seen, hits = check_readings(row, versions, index)
    check(not (set(seen) & set(shown)), "repeated public example")
    held = sorted(set(seen) | set(shown))
    check(len(held) < len(points), "no untouched input")
    paths = {"public": score(row, versions, held, "public", "retained")}
    effects = {}
    for k, work in row["paths"].items():
        for end in ENDS:
            paths[k + "." + end] = score(row, versions, held, k, end)
        if k in versions:
            effects[k] = classify(versions["start"], versions[k])
        if work["reason"] == "eligible":
            previous = set(index[encode(z["input"])] for z in row["review"][k]["measurements"])
            check(
                not (set(versions[k]["errors"] + versions[k]["unknown"]) & (set(shown) | previous)),
                "relaxed commitment",
            )
            for f in work["steps"]["follow"].values():
                check(
                    all(index[encode(x["input"])] not in previous for x in f["measurements"]),
                    "remeasured old inputs as new evidence",
                )
    return dict(
        screened="",
        n=len(points),
        untested=len(points) - len(held),
        excluded=held,
        hits=hits,
        arms=paths,
        effects=effects,
        versions=versions,
    )


def summarize(rows, details):
    from checks.premise_review.tally import totals

    counts = Counter()
    detection = defaultdict(Counter)
    rechecks = defaultdict(Counter)
    arms = defaultdict(list)
    cost = {
        k: usage(c for r in rows for c in r["calls"] if k == "all" or c["purpose"] == k)
        for k in ("all", "port", "probe", "repair")
    }
    outcomes = {}
    for r in rows:
        k = r["trial"]["key"]
        d = details[k]
        counts["planned"] += 1
        if d["screened"]:
            counts["screen_" + d["screened"]] += 1
            continue
        counts["green"] += 1
        counts["points"] += d["n"]
        counts["unseen"] += d["untested"]
        counts["unknown"] += sum(len(s["unknown"]) for s in d["versions"].values())
        bad = status("start", d["versions"]) == "miss"
        counts["bad"] += bad
        for arm, v in d["arms"].items():
            arms[arm].append(v)
        for name, rv in r["review"].items():
            proof = bool(rv["proof"])
            detection[name].update(
                found=int(proof),
                consulted=int(rv["consulted"]),
                on_clean=int(proof and not bad),
                probes=len(rv["measurements"]),
            )
        outcomes[k] = [d["arms"][a]["state"] for a in ("public", "fixed.local", "joint.local")]
        for name, path in r["paths"].items():
            counts["decision_" + path["reason"]] += 1
            if name not in d["effects"]:
                continue
            effect = d["effects"][name]
            counts["edits"] += 1
            counts["any_introduced"] += bool(effect["introduced"])
            counts["any_persistent"] += bool(effect["persistent"])
            if path["reason"] != "eligible":
                continue
            counts["eligible_bad"] += status(name, d["versions"]) == "miss"
            counts["eligible_new"] += bool(effect["introduced"])
            for strategy, f in path["steps"]["follow"].items():
                i = d["hits"].get(name + "." + strategy)
                rechecks[strategy].update(
                    caught=int(i is not None),
                    introduced=int(i in effect["introduced"]),
                    old=int(i in effect["persistent"]),
                    probes=len(f["measurements"]),
                )
    return dict(
        counts=counts,
        detection=detection,
        rechecks=rechecks,
        physical=cost,
        outcomes=outcomes,
        delivery={k: totals(v) for k, v in arms.items()},
    )


def run(create=False, engine=None, tables=False):
    rows = ledger.records()
    sealed = parse_json(REFERENCE.read_text("utf8"))
    args = [(t, r, sealed[t.task]) for t, r in zip(campaign.schedule(), rows, strict=True)]
    if tables:
        check(not create and not engine, "read only")
        details = parse_json(OUTPUT.read_text("utf8"))["details"]
    else:
        if engine:
            items = [grade(a, engine) for a in args]
        else:
            with ThreadPoolExecutor(4) as pool:
                items = list(pool.map(grade, args))
        details = dict(zip([t.key for t, _, _ in args], items, strict=True))
    data = dict(
        receipts=text_hash(ledger.RECEIPTS), details=details, summary=summarize(rows, details)
    )
    publish_or_check(OUTPUT, data, create and not engine)
    if engine:
        publish_or_check(CROSS, {"report": digest(data), **engine.report()}, create)
        check(not engine.different, "different readings")
    s = data["summary"]
    print(s["counts"], s["physical"]["all"])
    for key, v in sorted(s["delivery"].items()):
        print(key, *(v[k] for k in ("good", "miss", "hold", "calls", "tokens")))
