"""Post-score composition test. Exercise only the original work surface and recorded responses.

For the main and repeat blocks the anchor is the complete controller. For the
forced failed drafts it is the arm retaining old windows. Never switch anchors
mid-run or look up another answer on divergence. No network nor model client.
"""
from __future__ import annotations
from argparse import ArgumentParser
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory
import json

from checks.engineering.ledger import check
from checks.tenth.design import execute, schedule
from checks.tenth.sources import tree
from checks.tenth.tickets import steps
from discovery.record import digest
from integrated_agent.controller import Session, Policy
from integrated_agent.runtime import Runtime
from integrated_agent.storage import Copy
from .account import HERE, records, cost, publish
from .grading import outcome
from .handoff import MOVES, move
from .replay import Answers, evidence
from .second_edit import seed
from .second_review import Replies, RESULT
from .second_order import restored

FILE = HERE / "reduced.json"


class Reduced(Session):
    """Table recovery, revalidation, current source on demand. Keep existing validation boundaries."""

    def __init__(self, *args, **kwargs):
        kwargs["policy"] = Policy(compact=False, review="off", parallel=False)
        super().__init__(*args, **kwargs)

    def context(self):
        return self.space.prompt, self.agent.history

    def next(self, left):
        w = self.space
        history = self.agent.history
        if w.state in MOVES:
            return {"op": move(w.state, left)}, "reconcile"
        if not history and w.stage:
            return {"op": "verify"}, "revalidate"
        failed = history and history[-1][1]["status"] == "failed"
        if failed and left > 1 and w.latest:
            return {"op": "read", "files": w.latest[:4]}, "refresh"
        if not w.inline and (not history or (failed and left > 1 and not w.latest)):
            return {"op": "read"}, "locate"
        return {"op": "model"}, "propose"


def after_edit(row, parent, rt):
    t = row["trial"]
    h = t["h"]
    first = tree(h)
    before, plan, _ = seed(t, parent)
    with TemporaryDirectory(prefix="reduced-") as d:
        working = Copy(Path(d), first)
        if first != before:
            working.begin(before, steps(h)[0].binding())
        run = Reduced(working, steps(h)[-1], rt, Replies(row), t["key"], 2)
        ids = list(dict.fromkeys(e["file"] for e in plan["edits"]))[:4]
        check(run.invoke({"op": "read", "files": ids})["status"] == "read", "missing context")
        check(run.invoke(plan)["status"] == "failed", "invalid failure")
        stage = run.play()
        working.finish()
        delta = {n: s for n, s in working.inspect().items() if first[n] != s}
        check(not working.pending, "unconfirmed revision")
        return dict(trial=t, stages=[stage], io=working.log, delta=delta)


def public_trace(row):
    """Project only the optional probe internals out. Preserve binding, outputs and failures."""
    data = evidence(row)
    for stage in data["stages"]:
        for event in stage["tests"]:
            check(
                not event["confirmation"]
                and event["cells"] == len(event["mandatory"]) + 2 * len(event["probes"]),
                "cannot drop a confirmed case or an unaccounted observation",
            )
            for k in ("mode", "cells", "probes", "confirmation"):
                del event[k]
    return data


def item(row, ok):
    stages = row["stages"]
    calls = [c for s in stages for c in s["calls"]]
    tests = [v for s in stages for v in s["tests"]]
    return dict(
        anchor=row["trial"]["key"],
        steps=dict(
            Counter(d["why"] for s in stages for d in s["decisions"] if d["why"] != "propose")
        ),
        verified=digest(public_trace(row)),
        questions=len(calls),
        tokens=cost(calls)["total_tokens"],
        required=sum(len(v["mandatory"]) for v in tests),
        removed=sum(2 * len(v["probes"]) for v in tests),
        ok=ok,
    )


def compare(row, got):
    check(
        all(t["mode"] == "visible" and not t["probes"] for s in got["stages"] for t in s["tests"]),
        "additional probe executed",
    )
    check(
        digest(public_trace(row)) == digest(public_trace(got)),
        "different trace " + row["trial"]["key"],
    )


def analyze(reexecute=False):
    rt = Runtime() if reexecute else None
    rows = {r["trial"]["key"]: r for r in records()}
    data = {"primary": [], "repeat": [], "draft": []}
    for spec in schedule():
        if spec.arm != "independent":
            continue
        r = rows[spec.key]
        if rt:
            got = execute(spec, Answers(r), rt, Reduced)
            compare(r, got)
        data["repeat" if spec.wave == 3 else "primary"].append(item(r, outcome(r)["ok"]))
    extra = json.loads(RESULT.read_bytes())["items"]
    for r in restored():
        t = r["trial"]
        if t["arm"] != "no-compact":
            continue
        if rt:
            got = after_edit(r, rows[t["origin"]], rt)
            compare(r, got)
        data["draft"].append(item(r, extra[t["key"]]["ok"]))
    out = {}
    for k, group in data.items():
        totals = {
            f: sum(x[f] for x in group)
            for f in ("questions", "tokens", "required", "removed", "ok")
        }
        out[k] = dict(totals, n=len(group), paths=group)
    return out


if __name__ == "__main__":
    p = ArgumentParser()
    p.add_argument("--create", action="store_true")
    opt = p.parse_args()
    result = analyze(True)
    publish(FILE, result, opt.create)
    for label, values in result.items():
        print(label, {k: v for k, v in values.items() if k != "paths"})
