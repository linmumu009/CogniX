"""Targeted, post-outcome controls. Six calls per known failure family, no new model data.

A human writes the extra interface and direct cases after inspecting failures.
The recorded open and licensed inspections vary only the compatibility clause.
Both automatic policies then see the same enlarged vocabulary and clause.
"""
from __future__ import annotations

from argparse import ArgumentParser
from copy import deepcopy
from dataclasses import replace
from itertools import product
from unittest.mock import patch
import json
from checks.engineering.ledger import check
from checks.tenth.reserve import inputs
from checks.tenth.sources import tree
from checks.tenth.tickets import steps
from discovery.record import digest, encode
from integrated_agent import review
from integrated_agent.runtime import Runtime
from premise_agent.domain import accepts
from .account import HERE, publish
from .boundary import cases
from .boundary_review import portfolio, measure
from .diagnose import artifacts

FILE = HERE / "callers.json"
TASKS = ("6522f86", "2e7ffcc", "73413b9")


def additions(h):
    t = steps(h)[-1]
    spec = deepcopy(t.surface.spec)
    api = t.surface.api
    if h == "6522f86":
        specs = ["+8.2f", "14.2%", "=+12.0f"]
        more = dict(nan=["@default"], spec=specs)
        api = api.replace(
            "return {text:d.formatLocale",
            "if(x.nan==='@default')return {text:d.format(x.spec)(value)};\nreturn {text:d.formatLocale",
        )
        rule = dict(nan=["@default"], spec=specs, value=["missing", "nan"])
        points = [dict(nan="@default", spec=s, value=v) for s, v in product(specs, rule["value"])]
    elif h == "2e7ffcc":
        arrays = [[9, 7, 3], [8, 6, 5, 4], [40, 30, 20, 10]]
        more = dict(api=["rawSorted"], values=arrays)
        api = api.replace(
            "const a=x.values.slice();",
            "const a=x.values.slice();\nif(x.api==='rawSorted')return {answer:q.quantileSorted(a,p)};",
        )
        rule = dict(api=["rawSorted"], values=arrays, p=[0, 1])
        points = [
            dict(api="rawSorted", values=a, p=p, bounds=[]) for a, p in product(arrays, rule["p"])
        ]
    else:
        check(h == "73413b9", "unknown task")
        large = ["8.13e+10", "3.14e+11", "8.2e+7", "6.4e+9", "1.2e+10", "1.23e+19"]
        more = dict(spec=["~r"], value=large)
        rule = more
        points = [dict(spec="~r", value=v) for v in large]
    for k, vals in more.items():
        spec["properties"][k]["enum"].extend(vals)
    surface = replace(t.surface, api=api, spec=spec)
    grant = replace(surface, stable=surface.stable + [rule])
    prior = inputs(h) + [r["input"] for r in t.tests] + cases()[h][0]
    check(
        len(set(map(encode, points))) == len(points) == review.CAP
        and not set(map(encode, points)) & set(map(encode, prior)),
        "overlapping call",
    )
    for x in points:
        check(accepts(spec, x) and not accepts(t.surface.spec, x), "already visible")
        check(not surface.compatible(x) and grant.compatible(x), "different license")
    return points, replace(t, surface=surface), replace(t, surface=grant)


def inspect(ticket, h, files, rt, mode, points=None):
    inspector = review.Review(ticket, tree(h), rt, parallel=False)
    if points is not None:
        # Substitute just the sampling step in this isolated process. A case is not
        # an existing proven counterexample. Keep the original proof and rerun logic.
        selected = [{"input": x, "origin": "direct"} for x in points]
        with patch.object(review, "select", return_value=selected) as sampler:
            result = inspector.inspect(files, mode)
        sampler.assert_called_once()
    else:
        result = inspector.inspect(files, mode)
    (event,) = inspector.events
    check(
        all(v["ok"] for v in event["mandatory"]) and len(event["probes"]) == review.CAP,
        "missing check",
    )
    confirmed = [v["index"] for v in event["confirmation"] if v["confirmed"]]
    check(result["status"] == ("failed" if confirmed else "submitted"), "unexplained decision")
    return dict(
        selected=[v["input"] for v in event["probes"]],
        confirmed=confirmed,
        changed=[i for i, v in enumerate(event["probes"]) if v["different"]],
        binding=event["binding"],
        trace=digest(event),
    )


def contrast(v8):
    rt = Runtime()
    plans, _ = portfolio()
    result = {}
    for h in TASKS:
        xs, opened, licensed = additions(h)
        reports = {}
        for sig, files in artifacts(h, plans):
            actual, issues = measure(rt, v8, h, files, licensed.surface.programs(xs))
            check(not issues and all("value" in y for y in actual), "uncertain direct result")
            if sig.endswith("-old"):
                baseline = actual
                continue
            if sig.endswith("-fix"):
                check(baseline == actual, "reference changes a direct control")
            probe = dict(
                actual=actual,
                observed=inspect(opened, h, files, rt, "contrast", xs),
                licensed=inspect(licensed, h, files, rt, "contrast", xs),
                fixed=inspect(licensed, h, files, rt, "fixed"),
                contrast=inspect(licensed, h, files, rt, "contrast"),
            )
            reports[sig] = probe
        result[h] = dict(inputs=xs, original=baseline, reports=reports)
        print(h, counts(reports), flush=True)
    return result


def counts(rows):
    return {
        "versions": len(rows),
        **{
            k: sum(bool(r[k]["confirmed"]) for r in rows.values())
            for k in ["observed", "licensed", "fixed", "contrast"]
        },
    }


def verify(data=None):
    if data is None:
        data = json.loads(FILE.read_bytes())
    check(set(data) == set(TASKS), "missing task")
    plans, _ = portfolio()
    for h, item in data.items():
        points, opened, licensed = additions(h)
        check(points == item["inputs"] and len(item["original"]) == 6, "wrong control")
        reports = item["reports"]
        check(
            reports.keys() == {k for k, f in artifacts(h, plans) if not k.endswith("-old")},
            "missing version",
        )
        for sig, r in reports.items():
            changed = [
                i
                for i, (a, b) in enumerate(zip(item["original"], r["actual"], strict=True))
                if encode(a) != encode(b)
            ]
            if sig.endswith("-fix"):
                check(not changed, "reference drift")
            for k in ["observed", "licensed", "fixed", "contrast"]:
                v = r[k]
                ticket = opened if k == "observed" else licensed
                check(
                    len(v["selected"]) == 6
                    and all(accepts(ticket.surface.spec, x) for x in v["selected"]),
                    "different budget or domain",
                )
                check(set(v["confirmed"]) <= set(v["changed"]) <= set(range(6)), "invalid veto")
                if k in ("observed", "licensed"):
                    check(
                        v["selected"] == points and v["changed"] == changed,
                        "different direct calls",
                    )
                    check(
                        v["confirmed"] == (changed if k == "licensed" else []),
                        "unexpected authorization",
                    )
    return data


if __name__ == "__main__":
    p = ArgumentParser()
    p.add_argument("--create", action="store_true")
    opts = p.parse_args()
    from checks.engineering_v8 import browser

    with browser() as (_, engine):
        result = contrast(engine)
    publish(FILE, verify(result), opts.create)
