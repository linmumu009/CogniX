"""Reconstruct each paid path and each candidate before opening independent evaluations."""
from __future__ import annotations
from concurrent.futures import ThreadPoolExecutor

from checks.engineering.ledger import check, text_hash
from checks.engineering_review.review import independent_lines
from checks.green_review.compatibility import publish_or_check
from checks.green_review.engines import Engines
from discovery.record import digest
from engineering.runner import run_tests, failures
from engineering.workspace import revision
from . import calibrate, callers, campaign, downstream, ledger, source, summary, tickets

GRADES = source.HERE / "grades.json"
BROWSER = source.HERE / "engine.json"


def independent(trial, row, artifacts):
    plans = {a["purpose"]: a["reply"].get("plan", {}) for a in row["calls"]}
    if not artifacts:
        check(row.get("excluded") == "invalid_draft", "lost submission")
        return
    if trial.start == "fresh":
        initial = independent_lines(source.files(trial.name, "parent"), plans["draft"])
    else:
        initial = source.files(trial.name, trial.start)
    check(initial == artifacts["start"] and revision(initial) == row["start"], "start changed")
    for name, f in artifacts.items():
        if name == "start":
            continue
        check(
            independent_lines(initial, plans[name]) == f
            and revision(f) == row["repairs"][name]["revision"],
            "changed edit",
        )
    if row["arms"]:
        check(
            set(row["arms"]) == set(campaign.ARMS) and not failures(row["screen"]), "not admitted"
        )
        for arm, r in row["arms"].items():
            policy = arm.removesuffix("_guided")
            d = row["decisions"][policy]
            check(
                d["version"] == row["start"]
                and d["binding"] == digest([row["mandate"], row["start"]]),
                "different binding",
            )
            check((r["outcome"] != "retain") == d["veto"], "unlicensed change")
            if r["outcome"] == "replace":
                check(
                    r["delivered"] == revision(artifacts[r["requests"][-1]])
                    and r["delivered"] != row["start"],
                    "different repair",
                )
            elif r["outcome"] == "retain":
                check(r["delivered"] == row["start"], "changed original")
            else:
                check(r["outcome"] == "hold" and r["delivered"] is None, "unrecognized hold")


def grade(k, module, engine=None):
    if engine:
        engine.stage = "grade"
    run = engine.cases if engine else run_tests
    tests = {**tickets.get(k).public, **downstream.hidden(k)}
    scores = run(callers.link(k, module), tests)
    check(scores.keys() == tests.keys(), "missing assessment")
    g = calibrate.grid(k, module, engine)
    bad = failures(scores)
    return {
        "fail": bad,
        "clean": not bad,
        "upstream": not (set(bad) - {"stable1", "stable2"}),
        "strict": not (bad or g["contradictions"] or g["unreadable"]),
        "domain": g,
    }


def replay(item, engine=None):
    trial, row = item
    paid = iter(row["calls"])

    def recall(*_):
        a = next(paid)
        return {k: a[k] for k in ("debit", "reply", "us")}

    copy, artifacts = campaign.run(trial, recall, row["contract"], engine, row["jobs"])
    check(
        next(paid, None) is None and digest(copy) == digest(row),
        "different trajectory " + trial.key,
    )
    independent(trial, row, artifacts)
    versions = {}
    for f in artifacts.values():
        key = revision(f)
        if key not in versions:
            versions[key] = grade(trial.name, f, engine)
    for arm, act in row["arms"].items():
        if act["delivered"]:
            check(act["delivered"] in versions, "missing release")
        d = row["decisions"][arm.removesuffix("_guided")]
        initial = versions[row["start"]]
        for proof in d["proofs"]:
            check(
                proof["point"] in initial["domain"]["contradictions"], "finding did not reproduce"
            )
    return {"trial": trial.key, "versions": versions}


def run(create=False):
    rows = ledger.records()
    items = list(zip(campaign.schedule(), rows, strict=True))
    with ThreadPoolExecutor(4) as pool:
        results = list(pool.map(replay, items))
    stats = summary.report(rows, results)
    out = {
        "archive": text_hash(ledger.RECEIPTS),
        "seal": text_hash(ledger.SEAL),
        "artifacts": results,
        "summary": stats,
    }
    publish_or_check(GRADES, out, create)
    summary.show(stats)


def second(create=False):
    from checks.engineering_v8 import browser
    from decision_agent.model import parse_json

    rows = ledger.records()
    primary = parse_json(GRADES.read_text("utf8"))
    with browser() as (_, v8):
        engine = Engines(v8)
        for t, r, g in zip(campaign.schedule(), rows, primary["artifacts"], strict=True):
            check(digest(replay((t, r), engine)) == digest(g), "different replay")
            print(
                t.key,
                sum(engine.counters.values()),
                "disagreements",
                len(engine.different),
                flush=True,
            )
    publish_or_check(
        BROWSER,
        {
            "grades": text_hash(GRADES),
            "counts": dict(engine.counters),
            "disagreements": engine.different,
        },
        create,
    )
