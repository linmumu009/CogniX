"""Supplemental challenge from the actual assertion text, with new documents for scoring.

Existing generic proposals are kept fixed. The test assumptions do not become universal rules.
"""
from __future__ import annotations
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from adjudication.mandate import Mandate, Rule
from adjudication.review import Review, authenticate
from checks.authority import campaign, edits, lab, ledger
from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.green_review.engines import Engines
from discovery.record import digest
from engineering.runner import failures
from engineering.workspace import revision
from . import consumers as caller

CAL = caller.HERE / "reality_calibration.json"
FILE = caller.HERE / "reality.json"
SECOND = caller.HERE / "reality_engine.json"
ARMS = ("public", "any", "prompted", "direct")


@lru_cache(None)
def authority(k):
    programs = [caller.editor(k), caller.expressions(k), caller.scenario(k), caller.ASSERTER]
    return Mandate.issue(
        "Update one key subject to the archived " + k + " caller observations",
        {"client": ["ordinary", k]},
        ("result", "details", "text"),
        (Rule("consumer at " + text_hash(caller.FILE)[:12], "must", lambda _: {"result": True}),),
        digest([programs, lab.mandate().scope]),
    )


def test(k, f, engine=None, again=False):
    m = authority(k)

    def probe(stage, points):
        return [caller.observation(f, k if p[0] else "ordinary", stage, engine) for p in points]

    result = Review(m, revision(f), probe, lambda: {}).run("local")
    authenticate(m, revision(f), {}, result)
    tested = [row for e in result["events"] if e["stage"] == "inspect" for row in e["observations"]]
    details = tested[0].get("value", {}).get("details", {}) if tested else {}
    extra = 0
    stable = True
    if again and not result["gaps"] and not result["veto"]:
        # A successful replacement needs a separate positive replay and unchanged exact bytes.
        trace = probe("verify", [(0,), (1,)])
        first = [
            x
            for e in result["events"]
            if e["stage"] in ("control", "inspect")
            for x in e["observations"]
        ]
        stable = digest(first) == digest(trace)
        extra = len(trace)
    return {
        "trigger": result["veto"],
        "gaps": result["gaps"],
        "stable": stable,
        "approved": not result["gaps"] and not result["veto"] and stable,
        "fail": [name for name, passed in details.items() if not passed],
        "receipt": digest(result),
        "observations": result["cells"] + extra,
    }


def alternate_sources():
    # One field outside the old caller's authority and a context only this caller exercises.
    s = edits.PORT
    mark = "const text=source.slice(bom.length);"
    check(s.count(mark) == 1, "source moved")
    return {
        "context": {
            edits.MODULE: s.replace(
                mark,
                "const text=keys[0]==='model'?stripComments(source.slice(bom.length)):source.slice(bom.length);",
            )
        },
        "late": {
            edits.MODULE: s.replace(
                mark,
                "const text=source.includes('more')?stripComments(source.slice(bom.length)):source.slice(bom.length);",
            )
        },
    }


def calibrated(item):
    name, f = item
    check(not failures(lab.screen(f)), "invalid trial")
    raw = lab.observe(f)
    info = {"fields": campaign.fields(raw), "gaps": raw["gaps"]}
    for k in caller.C:
        info[k] = {"old": test(k, f), "shadow": caller.shadow(f, k)}
    return name, info


def calibration():
    entries = {name: edits.module(name) for name in edits.ITEMS}
    entries.update(alternate_sources())
    with ThreadPoolExecutor(3) as pool:
        table = dict(pool.map(calibrated, entries.items()))
    check(
        not table["context"]["fields"] and table["context"]["restart"]["old"]["trigger"],
        "missing conditional control",
    )
    check(
        not table["late"]["restart"]["old"]["trigger"] and table["late"]["restart"]["shadow"],
        "missing hidden miss",
    )
    for k in caller.C:
        check(
            all(
                table[x][k]["old"]["approved"] and not table[x][k]["shadow"]
                for x in ("route", "extension", "port", "touch")
            ),
            "bad reference",
        )
    return table


def eligible(row):
    item = row["attempts"].get("replacement", {})
    return bool(
        item.get("screen")
        and not failures(item["screen"])
        and item["revision"] != row["attempts"]["start"]["revision"]
    )


def policies(row, initial, repair, shadow):
    out = {}
    current = row["attempts"]["start"]["review"]
    extra = row["attempts"].get("replacement", {})
    potential = bool(current["proofs"])
    next_ok = eligible(row)
    calls = [a["reply"] for a in row["calls"] if a["purpose"] == "repair"]
    check(len(calls) == int(potential), "changed offer")
    for name in ARMS:
        generic = name in ("any", "prompted")
        direct = name == "direct" or (name == "prompted" and (potential or bool(current["gaps"])))
        veto = initial["trigger"] if direct else (name == "any" and potential)
        decision = "start"
        if veto:
            decision = None
            if next_ok:
                if name == "any":
                    if (
                        extra.get("confirmed")
                        and not extra["review"]["proofs"]
                        and not extra["review"]["gaps"]
                    ):
                        decision = "replacement"
                elif repair and repair["approved"]:
                    decision = "replacement"
        charged = calls if veto else []
        count = initial["observations"] if direct else 0
        if direct and veto and next_ok:
            count += repair["observations"]
        if generic:
            count += current["cells"]
            if name == "any" and veto and "review" in extra:
                count += extra["review"]["cells"] * 2
        # Held callers use different input bytes from the assertions presented to the actor.
        valid = decision is not None and not shadow[decision]
        prior = not shadow["start"]
        out[name] = {
            "decision": decision,
            "veto": veto,
            "n": 1,
            "good": int(valid),
            "old_good": int(prior),
            "gain": int(not prior and valid),
            "loss": int(prior and not valid),
            "false_veto": int(veto and prior),
            "bad": int(decision is not None and not valid),
            "hold": int(decision is None),
            "no_offer": int(veto and not calls),
            "asked": int(direct),
            "cells": count,
            "requests": len(charged),
            "tokens": sum(x.get("total_tokens", 0) for x in charged),
        }
    return out


def evaluate(item, engine=None):
    trial, row = item
    if not row["roles"]:
        return {}
    if engine:
        engine.key = trial.key
        engine.stage = "consumer"
    paid = iter(row["calls"])

    def recall(*args):
        a = next(paid)
        return {k: a[k] for k in ("us", "reply", "debit")}

    snapshot, modules = campaign.run(trial, recall, row["contract"], timing=row["us"])
    check(
        digest(snapshot) == digest(row) and next(paid, None) is None, "non-identical bytes or path"
    )
    results = {}
    for k in caller.C:
        start = test(k, modules["start"], engine)
        new = None
        if eligible(row):
            new = test(k, modules["replacement"], engine, True)
        shadow = {s: caller.shadow(f, k, engine) for s, f in modules.items() if s == "start" or new}
        acts = policies(row, start, new, shadow)
        results[k] = {"initial": start, "repair": new, "held": shadow, "actions": acts}
    return results


def report(pairs):
    results = {}
    for k in caller.C:
        groups = {}
        for group in ("archive", "control", "fresh", "all"):
            panel = [x[k] for r, x in pairs if x and group in ("all", r["trial"]["cohort"])]
            group_totals = {}
            for a in ARMS:
                totals = Counter()
                for case in panel:
                    x = case["actions"][a]
                    totals.update({k: int(v) for k, v in x.items() if k != "decision"})
                check(
                    totals["n"] == totals["good"] + totals["bad"] + totals["hold"],
                    "missing decision",
                )
                group_totals[a] = totals
            groups[group] = group_totals
        results[k] = groups
    return results


def run(create=False, engine=None):
    rows = ledger.records()
    src = list(zip(campaign.schedule(), rows, strict=True))
    if engine:
        data = [evaluate(x, engine) for x in src]
    else:
        with ThreadPoolExecutor(3) as pool:
            data = list(pool.map(evaluate, src))
    out = {
        "consumers": text_hash(caller.FILE),
        "records": text_hash(ledger.RECEIPTS),
        "judge": text_hash(caller.HERE / "consumers.py"),
        "policy": text_hash(caller.HERE / "reality.py"),
        "receipts": {r["trial"]["key"]: v for r, v in zip(rows, data, strict=True)},
        "results": report(list(zip(rows, data, strict=True))),
    }
    publish_or_check(FILE, out, create and not engine)
    if engine:
        publish_or_check(SECOND, {"record": text_hash(FILE), **engine.report()}, create)
    for k, t in out["results"].items():
        for name, d in t["all"].items():
            print(
                k,
                name,
                *(
                    d[x]
                    for x in (
                        "n",
                        "good",
                        "false_veto",
                        "hold",
                        "bad",
                        "requests",
                        "tokens",
                        "cells",
                    )
                ),
            )


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    p.add_argument("--browser", action="store_true")
    p.add_argument("--calibrate", action="store_true")
    a = p.parse_args()
    if a.calibrate:
        publish_or_check(CAL, calibration(), a.create)
    elif a.browser:
        from checks.engineering_v8 import browser

        with browser() as (_, v8):
            run(a.create, Engines(v8))
    else:
        run(a.create)
