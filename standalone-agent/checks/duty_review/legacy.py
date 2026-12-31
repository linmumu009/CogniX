"""Post-hoc routing of three known stage-seven incidents through the adjudicator.

Retain exact historical model probes, keep experiments separate from caller requirements,
and explicitly represent an unavailable timer. No new completions or new accuracy sample.
"""
from __future__ import annotations

from adjudication.mandate import Rule
from checks.delivery_review.followup import ARRAY, OUTPUT, MICROTASK, Diagnostic
from checks.duty.lab import MISSING, instrument
from checks.engineering.ledger import check
from checks.green_review.compatibility import publish_or_check
from checks.lineage import runtime
from discovery.record import digest
from engineering.workspace import revision
from responsibility.lab import Change, program, worker
from .order import HERE
from .rules import audited

FILE = HERE / "legacy.json"
SCENARIOS = {
    "h009": ("h009.initial", "h009.discover", "h002.initial", "h023.initial"),
    "h018": ("h018.initial", "h018.short", "h013.initial"),
    "h015": ("h015.initial", "h015.fixed"),
}
CALLER = (
    """const C=load('command.js').Command;
const removeDefault=false,installDefault=false;
const {inherited,local,parent}=(()=>{"""
    + OUTPUT
    + """
})();
return JSON.stringify([inherited,local,parent]);"""
)
ONE_INCREMENT = """const j=load('json.js').jsonDiff;
const inc=(key,v)=>typeof v==='number'?v+1:v;
return JSON.stringify(j.castInput({a:3},{stringifyReplacer:inc})===JSON.stringify({a:3},inc,2));"""
END = "const result=(()=>{" + ARRAY + "})();return JSON.stringify(result.end);"
DISABLED = {"value": {"missing_module": "disabled"}}


def setup(diag, incident):
    inv = diag.rows[incident]["arms"]["discover"]["investigations"][0]
    nums = (1, 2) if incident == "h018" else (2,)
    exps = [inv["experiments"][i] for i in nums]
    old = [inv["results"][i]["observations"] for i in nums]
    check(all(x[1] == old[0][1] for x in old), "different controls")
    programs = [program(exps[0]["body"], False), *(program(p["body"], True) for p in exps)]
    ordinary = old[0][1]["value"]
    expected = [
        True if x["kind"] == "contract" else obs[2]["value"]
        for x, obs in zip(exps, old, strict=True)
    ]
    if incident == "h009":
        new, obligation = CALLER, [80, 40, 80]
    elif incident == "h018":
        new, obligation = ONE_INCREMENT, True
    else:
        new, obligation = END, [0, False, "", 1]
        # The observed error of an old harness is not an expected callback.
        expected = [{**ordinary, "mode": "cb"}]
    return programs + [new], [ordinary, *expected, obligation], [old[0][1], *(x[3] for x in old)]


def incident_replay(diag, k, case, with_jobs=False):
    trial, arm = case.split(".")
    files = diag.files[trial][arm]
    leaf = next(iter(files))
    programs, targets, archived = setup(diag, k)
    top = len(targets) - 1
    full = runtime.bundle(files, {runtime.LATER: None} if k == "h009" else {})
    if with_jobs:
        full["base.js"] = MICROTASK + full["base.js"]
    off = {**full, leaf: next(iter(MISSING.values()))}
    raw = {}

    def observe(stage, points):
        override = stage == "disable"
        key = (stage, tuple(points))
        if key not in raw:
            group = off if override else full
            jobs = [(0, instrument(programs[p]) if override else programs[p]) for (p,) in points]
            raw[key] = worker(Change("legacy", group, group, {}), jobs)
        results = []
        for x in raw[key]:
            v = x.get("value")
            if x == DISABLED or "value" not in x:
                results.append(x)
            elif k == "h015" and isinstance(v, dict) and "setTimeout" in v.get("error", ""):
                results.append({"error": "timer unavailable"})
            else:
                results.append({"value": {"result": v}})
        return results

    results = {}
    rules = (
        Rule(
            "ordinary caller",
            "must",
            lambda v: {"result": targets[v[0]]} if v[0] in (0, top) else {},
        ),
    )
    forecasts = [(n, "result", targets[n]) for n in range(1, top)]
    for label, role in (("scoped", "advice"), ("expanded", "must")):
        extra = Rule(
            "proposed extension",
            role,
            lambda v: {"result": targets[v[0]]} if 0 < v[0] < top else {},
        )
        results[label] = audited(
            top + 1,
            ("result",),
            (*rules, extra),
            observe,
            revision(files),
            digest([programs, revision(full)]),
            forecasts,
            ("repeat", "direct", "follow"),
        )
    readings = {}
    for (stage, points), rows in raw.items():
        if stage in ("inspect", "control"):
            for (n,), x in zip(points, rows, strict=True):
                check("value" in x, "instrument error")
                readings[n] = x
    if case == k + ".initial" and not with_jobs:
        check([readings[i] for i in range(top)] == archived, "failed to reproduce exact original")
    check(len(readings) == top + 1, "not all caller examples checked")
    return {
        "source": k,
        "candidate": revision(files),
        "programs": digest(programs),
        "targets": targets,
        "observations": [readings[i]["value"] for i in range(top + 1)],
        **results,
    }


def evaluate():
    diag = Diagnostic()
    out = {}
    for k, examples in SCENARIOS.items():
        for case in examples:
            out[case] = incident_replay(diag, k, case)
            if k == "h015":
                out[case + ".micro"] = incident_replay(diag, k, case, True)
    return out


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    data = evaluate()
    publish_or_check(FILE, data, p.parse_args().create)
    for k, r in data.items():
        print(
            k,
            r["observations"][-1],
            r["scoped"]["repeat"]["veto"],
            r["scoped"]["follow"]["proofs"],
            r["expanded"]["follow"]["proofs"],
            r["expanded"]["follow"]["gaps"],
        )
