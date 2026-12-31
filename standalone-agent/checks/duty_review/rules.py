"""Reintroduce mistaken acceptance assumptions on actual, correct releases.

These experiments deliberately inject bad authority into a trusted host. None of the
policies have access to the reference version, and none can repair an absent mandate.
"""
from __future__ import annotations

from adjudication.mandate import Mandate, Rule
from adjudication.review import Review, authenticate
from checks.duty.callers import link, prelude
from checks.duty.lab import MISSING, instrument, Change, worker
from checks.duty.source import files
from checks.duty.tickets import get
from checks.engineering.ledger import check
from checks.green_review.compatibility import publish_or_check
from discovery.record import digest, encode
from engineering.workspace import revision
from .order import HERE

FILE = HERE / "rules.json"
EXAMPLES = ("document", "heading", "pair")


def plan(forecasts):
    """Migration of earlier readings to today's bounded forecast format, never a fresh reply."""
    return {
        "recommend": "keep",
        "reason": "Reconstruction for a diagnostic.",
        "experiments": [
            {
                "field": f,
                "indices": [n],
                "expected": encode(y),
                "reason": "Recheck an earlier assumption.",
            }
            for n, f, y in forecasts
        ],
    }


def audited(steps, fields, terms, evidence, version, scope, forecasts, modes):
    m = Mandate.issue("Caller check", {"probe": list(range(steps))}, fields, terms, scope)
    proposal = plan(forecasts)
    obj = {}
    for p in modes:
        d = Review(m, version, evidence, lambda: proposal).run(p)
        authenticate(m, version, proposal, d)
        check(not d.get("invalid") and d["stop"] != "unavailable", "bad diagnostic")
        obj[p] = {k: d[k] for k in ("stop", "veto", "gaps", "inputs", "residual", "cells")}
        obj[p]["alerts"] = [x["point"][0] for x in d["claims"] if x.get("reproduced")]
        obj[p]["proofs"] = [[x["point"][0], x["field"]] for x in d["proofs"]]
    return obj


def exercise(k):
    # The inline-comment case is from the withheld caller, not a new payment or training input.
    if k == "pair":
        source = "key: # inline\n  nested: hi\n"

        def print_test(text):
            return (
                prelude(k)
                + "const s="
                + encode(text)
                + ";"
                + """const t=String(YAML.parseDocument(s));
return JSON.stringify({result:t.includes('# inline')&&same(YAML.parse(t),{key:{nested:'hi'}})&&
String(YAML.parseDocument(t))===t,exact:t===s,printed:t});"""
            )

        programs = [print_test("key:\n  # inline\n  nested: hi\n"), print_test(source)]
        return (
            programs,
            ("result", "exact", "printed"),
            {"result": True},
            {"result": True},
            "exact",
            True,
        )
    tic = get(k)
    point = (0, 0, 2) if k == "document" else (0, 0, 1)
    anchor = tic.mandate.cells[0]
    programs = [tic.body(anchor.point), tic.body(point)]
    old = "x: 1\n# note\n" if k == "document" else ["-h", "--help", "About:", "display help"]
    return (
        programs,
        tic.mandate.fields,
        anchor.required(),
        tic.mandate.find(point).required(),
        "result",
        old,
    )


def incident(k):
    programs, fields, control, correct, field, old = exercise(k)
    release = files(k, "release")
    full = link(k, release)
    off = link(k, MISSING)
    logs = {}

    def observe(stage, points):
        key = (stage, tuple(points))
        if key not in logs:
            group = off if stage == "disable" else full
            run = Change("assumptions", group, group, {})
            jobs = [
                (0, instrument(programs[p]) if stage == "disable" else programs[p])
                for (p,) in points
            ]
            logs[key] = worker(run, jobs)
        return logs[key]

    # A separate true claim on the positive control remains in every variant.
    ctrl = Rule("normal caller", "must", lambda v: control if not v[0] else {})
    real = Rule("actual request", "must", lambda v: correct if v[0] else {})
    bad = Rule("earlier assumption", "must", lambda v: {field: old} if v[0] else {})
    twin = Rule("copy of the assumption", "must", bad.derive)
    hint = Rule(bad.source, "advice", bad.derive)
    choices = {
        "recovered": (real, hint),
        "misstated": (bad,),
        "duplicated": (bad, twin),
        "both": (real, bad),
        "advisory": (hint,),
    }
    results = {}
    for mode, extras in choices.items():
        results[mode] = audited(
            2,
            fields,
            (ctrl, *extras),
            observe,
            revision(release),
            digest([revision(full), programs]),
            [(1, field, old)],
            ("repeat", "direct"),
        )
    val = observe("inspect", [(1,)])[0]["value"]
    check(all(r["repeat"]["veto"] for r in results.values()), "not repeatable")
    for name, r in results.items():
        # In pair the faulty extra field does NOT conflict with a separate true field.
        expected = name in {"misstated", "duplicated"} or (name == "both" and k == "pair")
        check(r["direct"]["veto"] == expected, "wrong attribution")
    return {
        "release": revision(release),
        "actual": val,
        "field": field,
        "old": old,
        "obligation": correct,
        "tests": results,
    }


def evaluate():
    return {k: incident(k) for k in EXAMPLES}


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    data = evaluate()
    publish_or_check(FILE, data, p.parse_args().create)
    for k, row in data.items():
        print(k, row["actual"], [a for a, b in row["tests"].items() if b["direct"]["veto"]])
