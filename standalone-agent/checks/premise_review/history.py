"""Retrospective calibration only. Rank actual calls, never the synthetic mismatch switch."""

from __future__ import annotations

from copy import deepcopy
from pathlib import Path
from checks.authority import ledger, lab, edits
from checks.duty import tickets, callers
from checks.duty_review import consumers, path_shapes, boundary
from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.premises.tasks import obj, pick
from discovery.record import digest, encode
from premise_agent.domain import Job
from premise_agent.search import Search

HERE = Path(__file__).resolve().parent
REPORT = HERE / "history.json"
CROSS = HERE / "history_engines.json"


def observed(values):
    # Keep the atom vocabulary observed. At record nodes try dropping a member.
    if all(isinstance(v, dict) for v in values):
        keys = sorted(set(k for v in values for k in v))
        return obj(**{k + "?": observed([v[k] for v in values if k in v]) for k in keys})
    by_bytes = {encode(v): v for v in values}
    return pick(*[by_bytes[k] for k in sorted(by_bytes)])


def choices(job, initial, final):
    search = Search(job, initial, final)
    return {
        "initial": len(job.calls),
        "relations": [r.describe() for r in search.rules],
        "selected": {k: search.choose(k, 6) for k in ("fixed", "local")},
    }


def eof(engine=None):
    t = tickets.get("eof")
    history = boundary.candidates()
    # Capture the library arguments made by the OLD four-parameter program, before any outcome.
    prefix = callers.prelude("eof")
    check(t.program.startswith(prefix), "legacy entry")
    capture = (
        "const applyPatch=(text,patch,options)=>({text,patch,options});" + t.program[len(prefix) :]
    )
    recorded = consumers.run_vm(
        {}, ["const args=" + s.arguments + ";\n" + capture for s in t.mandate.cells], engine
    )
    points = [r["value"]["result"] for r in recorded]
    check(len(points) == 24 and len(set(map(encode, points))) == 24, "wrong sample")

    def see(f, rows):
        programs = [
            prefix + "\nconst {text,patch,options}=JSON.parse(" + encode(encode(p)) + ");\n"
            "return JSON.stringify({read:applyPatch(text,patch,options)});"
            for p in rows
        ]
        raw = consumers.run_vm(callers.link("eof", f), programs, engine)
        return [v["value"]["read"] for v in raw]

    original = see(history["paid"], points)
    check(original == see(history["upstream"], points), "premature disagreement")
    job = Job(
        t.mandate.task,
        obj(
            **{
                k: observed([p[k] for p in points])
                if k != "options"
                else pick(*[{"fuzzFactor": i} for i in (0, 1)])
                for k in sorted(points[0])
            }
        ),
        [{"input": p, "output": v} for p, v in zip(points, original, strict=True)],
        history["start"]["review.js"],
        digest(t.program),
    )
    out = choices(job, job.legacy, history["paid"]["review.js"])
    src = {p["patch"]: p["text"] for p in points}
    # Use the pre-existing customer scenarios only AFTER ranking. A later upstream test
    # is useful evidence under one mandate and out of scope under the original one.
    for candidates in out["selected"].values():
        tests = [r["input"] for r in candidates]
        paid = see(history["paid"], tests)
        upstream = see(history["upstream"], tests)
        for r, p, old, new in zip(candidates, tests, paid, upstream, strict=True):
            expected = src[p["patch"]]
            supported = expected == p["text"]
            strict = (
                not p["options"]["fuzzFactor"]
                and not expected.endswith("\n")
                and p["text"] == expected + "\n"
            )
            r.update(
                actual=old,
                upstream=new,
                old_right=supported and old != new,
                extended_right=(supported or strict) and old != new,
            )
            if strict:
                check(new is False, "incorrect strict target")
    return out


def capture_doc(engine=None):
    # Project original public acceptance and caller records to the actual document, path and value.
    mock = {
        edits.MODULE: "module.exports=(source,keys,next)=>{globalThis.record=[source,keys,next];return source}"
    }
    programs = [
        "await(async()=>{" + s + "})();return JSON.stringify(record);" for s in lab.PUBLIC.values()
    ]
    samples = [v["value"] for v in consumers.run_vm(mock, programs, engine)]
    samples += [[e.text, list(e.path), e.value] for e in lab.VISIBLE]
    rows = []
    for text, keys, next_value in samples:
        if len(keys) > 1:
            rows.append({"document": lab.read_jsonc(text), "keys": keys, "replacement": next_value})
    return rows


def event(p):
    doc = deepcopy(p["document"])
    target = doc
    present = True
    for k in p["keys"][:-1]:
        present &= k in target
        target = target.setdefault(k, {})
    target[p["keys"][-1]] = p["replacement"]
    return (lab.Event(encode(p["document"]), tuple(p["keys"]), p["replacement"], doc, ""), present)


def editor(engine=None):
    prior = dict(path_shapes.candidates(ledger.records()))
    base = prior["u009.start"]
    repair = prior["u009.replacement"]

    def see(f, points):
        events = [event(x)[0] for x in points]
        tests = list(map(path_shapes.execution, events))
        raw = consumers.run_vm(lab.bundle(f), tests, engine)
        return [
            path_shapes.project(e, v)["value"]["updated"] for e, v in zip(events, raw, strict=True)
        ]

    pts = capture_doc(engine)
    check(all(see(repair, pts)) and all(event(p)[1] for p in pts), "premature counterexample")
    spec = obj(**{k: observed([p[k] for p in pts]) for k in sorted(pts[0])})
    job = Job(
        lab.TASK,
        spec,
        [{"input": p, "output": True} for p in pts],
        base[edits.MODULE],
        digest(spec),
    )
    out = choices(job, job.legacy, repair[edits.MODULE])
    for candidates in out["selected"].values():
        tests = [r["input"] for r in candidates]
        old = see(base, tests)
        updated = see(repair, tests)
        for r, p, ok, now in zip(candidates, tests, old, updated, strict=True):
            r.update(
                prior=ok,
                repaired=now,
                old_right=event(p)[1] and not now,
                extended_right=not now,
                introduced=ok and not now,
            )
    return out


def run(create=False, engine=None):
    data = {"d048": eof(engine), "u009": editor(engine)}
    publish_or_check(REPORT, data, create and not engine)
    if engine:
        publish_or_check(CROSS, {"report": text_hash(REPORT), **engine.report()}, create)
        check(not engine.different, "different browser behavior")
    for name, r in data.items():
        for k, rows in r["selected"].items():
            print(
                name,
                k,
                "controls",
                r["initial"],
                "rights",
                sum(w["old_right"] for w in rows),
                [i for i, w in enumerate(rows, 1) if w["extended_right"]],
            )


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
