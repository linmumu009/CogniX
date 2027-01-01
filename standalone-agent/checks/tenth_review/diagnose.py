"""Explain observed differences, without reclassifying any paid submission."""
from __future__ import annotations
from argparse import ArgumentParser
from dataclasses import replace
import json
from checks.engineering.ledger import check
from checks.green_review.engines import same_cell
from checks.tenth.calibrate import public_domain
from checks.tenth.sources import tree
from checks.tenth.tickets import steps
from discovery.record import digest
from integrated_agent.runtime import Runtime
from integrated_agent.review import license_change
from .account import HERE, publish
from .boundary import cases
from .boundary_review import portfolio, measure

PATH = HERE / "diagnosis.json"
TIES = {
    ("grid", "6522f86"): ("-12   ", "-13   "),
    ("grid", "73413b9"): ("-0.12", "-0.13"),
    ("boundary", "6522f86"): ("+12undefined2", "+12undefined3"),
    ("boundary", "73413b9"): ("42.0312", "42.0313"),
}


def artifacts(h, plans, selected=None):
    yield h + "-old", tree(h)
    yield h + "-fix", tree(h, True)
    for sig, (job, f) in sorted(plans.items()):
        if h == job and (selected is None or sig in selected):
            yield sig, f


def rounding(rt, v8, plans):
    prior = json.loads((HERE / "coverage_engines.json").read_bytes())
    boundary = json.loads((HERE / "boundary_results.json").read_bytes())
    grid = json.loads((HERE / "coverage.json").read_bytes())["copies"]
    check(len(grid.keys() - plans.keys()) == 0, "missing green delivery")
    result = []
    for (scope, h), (quick, chrome) in TIES.items():
        points = public_domain(h) if scope == "grid" else cases()[h][0]
        surface = steps(h)[-1].surface
        for name, f in artifacts(h, plans, grid if scope == "grid" else None):
            if scope == "grid":
                rows = [(r["index"], r["quick"]) for r in prior["different"] if r["copy"] == name]
            else:
                item = boundary["references"][h]
                flags = (
                    item
                    if name.endswith("-fix")
                    else item["old"]
                    if name.endswith("-old")
                    else boundary["copies"][name]
                )["engines"]
                rows = [(int(i), None) for i, k in flags.items() if k == "mismatch"]
            obj = rt.compile(f, surface.entries)
            programs = surface.programs([points[i] for i, _ in rows])
            values = rt.run(obj, programs)
            target = {"value": {"result": {"text": chrome}}}
            other = v8(obj, {str(j): same_cell(src, target) for j, src in enumerate(programs)})
            for j, ((i, trace), v) in enumerate(zip(rows, values, strict=True)):
                check(
                    v == {"value": {"result": {"text": quick}}}
                    and (trace is None or digest(v) == trace),
                    "unexpected QuickJS result",
                )
                check(other[str(j)] == "pass", "unexpected browser rounding " + name + " " + str(i))
                result.append(
                    dict(scope=scope, copy=name, index=i, input=points[i], quickjs=quick, v8=chrome)
                )
    check(
        sum(r["scope"] == "grid" for r in result) == len(prior["different"]), "unexplained mismatch"
    )
    check(
        sum(r["scope"] == "boundary" and len(r["copy"]) == 72 for r in result)
        == sum(len(v["unconfirmed"]) for v in boundary["copies"].values()),
        "new unconfirmed cells",
    )
    return result


def contrast(rt, v8, h, plans):
    s = steps(h)[-1].surface
    if h == "6522f86":
        xs = [
            dict(nan=n, spec=p, value=v)
            for n in (None, "N/A.")
            for p in ("6.2f", "=+11.1f", ">15.1%")
            for v in ("missing", "nan")
        ]
        extra = replace(s, stable=s.stable + [dict(nan=[None], spec=["=+11.1f", ">15.1%"])])
    else:
        xs = [
            dict(op="precisionPrefix", value=v, reference=r)
            for v in ("0", "1", "0.1", "3")
            for r in (10, 0)
        ]
        extra = None
    observations = {}
    for sig, f in artifacts(h, plans):
        values, issues = measure(rt, v8, h, f, s.programs(xs))
        check(not issues, "unconfirmed contrast")
        observations[sig] = values
    old = observations[h + "-old"]
    ref = observations[h + "-fix"]
    if extra:
        check(
            all(a == b for x, a, b in zip(xs, old, ref) if x["nan"] is None),
            "new permission invalid on reference",
        )
    out = {}
    for sig, result in observations.items():
        out[sig] = [
            dict(
                input=x,
                old=a,
                reference=b,
                current=c,
                licensed=license_change(s, x, a, c)["verdict"],
                hypothetical=license_change(extra, x, a, c)["verdict"] if extra else None,
            )
            for x, a, b, c in zip(xs, old, ref, result, strict=True)
        ]
    return out


def timeouts(rt, v8):
    h = "2e7ffcc"
    surface = steps(h)[-1].surface
    old = tree(h)
    points = public_domain(h)
    bodies = surface.programs(points)
    obj = rt.compile(old, surface.entries)
    values = rt.run(obj, bodies)
    blocked = [i for i, v in enumerate(values) if v.get("error") == "limit"]
    # quantile and quantileIndex pass NaN on to the same old selection loop.
    from collections import Counter

    actual = Counter((points[i]["api"], points[i]["p"]) for i in blocked)
    check(
        actual
        == {
            (kind, p): n
            for kind, n in [("quantile", 4), ("quantileIndex", 4), ("quickselect", 6)]
            for p in ("nan", "bad")
        },
        "unexplained limit",
    )
    result = v8(obj, {str(i): same_cell(bodies[i], values[i]) for i in blocked})
    check(all(v == "limit" for v in result.values()), "browser limit mismatch")
    check(
        len(blocked) == json.loads((HERE / "coverage_engines.json").read_bytes())["limits"],
        "limit count",
    )
    return blocked


def audit(engine):
    plans, _ = portfolio()
    rt = Runtime()
    return dict(
        rounding=rounding(rt, engine, plans),
        limits=timeouts(rt, engine),
        contrast={h: contrast(rt, engine, h, plans) for h in ["6522f86", "932d0c1"]},
    )


def verify(boundary):
    """Reconcile saved per-engine exceptions and re-evaluate the authorization decisions."""
    d = json.loads(PATH.read_bytes())
    grid = json.loads((HERE / "coverage_engines.json").read_bytes())
    check(len(set(d["limits"])) == len(d["limits"]) == grid["limits"], "duplicate limits")
    xs = public_domain("2e7ffcc")
    check(all(xs[i]["p"] in ("bad", "nan") for i in d["limits"]), "unexpected limit")
    expected = {("grid", v["copy"], v["index"]) for v in grid["different"]}
    observed = dict(boundary["copies"])
    for h, r in boundary["references"].items():
        observed[h + "-old"] = r["old"]
        observed[h + "-fix"] = r
    expected.update(
        ("boundary", k, int(i))
        for k, r in observed.items()
        for i, flag in r["engines"].items()
        if flag == "mismatch"
    )
    seen = set()
    for r in d["rounding"]:
        group, name, i = r["scope"], r["copy"], r["index"]
        h = name[:7]
        seen.add((group, name, i))
        check((r["quickjs"], r["v8"]) == TIES[group, h], "unverified tie")
        points = public_domain(h) if group == "grid" else boundary["references"][h]["inputs"]
        check(r["input"] == points[i], "incorrect input")
    check(seen == expected and len(seen) == len(d["rounding"]), "missing engine explanation")
    check(set(d["contrast"]) == {"6522f86", "932d0c1"}, "missing diagnostic family")
    for h, items in d["contrast"].items():
        s = steps(h)[-1].surface
        check(
            items.keys() == {sig for sig in observed if sig.startswith(h + "-")},
            "omitted diagnostic version",
        )
        old, fix = items[h + "-old"], items[h + "-fix"]
        check(len(old) == (12 if h == "6522f86" else 8), "incorrect sample size")
        for values in items.values():
            for x, a, b in zip(values, old, fix, strict=True):
                check(
                    x["input"] == a["input"] == b["input"]
                    and x["old"] == a["current"]
                    and x["reference"] == b["current"],
                    "unpaired diagnosis",
                )
                check(
                    x["licensed"]
                    == license_change(s, x["input"], x["old"], x["current"])["verdict"],
                    "different license",
                )
                if h == "6522f86":
                    extra = replace(
                        s, stable=s.stable + [dict(nan=[None], spec=["=+11.1f", ">15.1%"])]
                    )
                    check(
                        x["hypothetical"]
                        == license_change(extra, x["input"], x["old"], x["current"])["verdict"],
                        "incorrect extra permission",
                    )
                else:
                    check(x["hypothetical"] is None, "unexpected grant")
    return d


if __name__ == "__main__":
    p = ArgumentParser()
    p.add_argument("--create", action="store_true")
    args = p.parse_args()
    from checks.engineering_v8 import browser

    with browser() as (_, v8):
        result = audit(v8)
    publish(PATH, result, args.create)
    print(
        "confirmed",
        len(result["rounding"]),
        "rounding differences and",
        len(result["limits"]),
        "limits",
    )
