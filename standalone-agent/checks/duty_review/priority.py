"""Counterfactual scope expansion using real calibration records. No new model responses."""
from __future__ import annotations

from collections import Counter
from dataclasses import replace

from adjudication.mandate import next_points
from checks.duty import tickets
from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.green_review.engines import Engines
from decision_agent.model import parse_json
from discovery.record import digest
from engineering.workspace import revision
import review_extension as policy
from . import boundary, order

FILE = order.HERE / "priority.json"
BROWSER = order.HERE / "priority_engine.json"
LIMITS = (4, 8, 12, 16, 24)


def hide(m, index, choice):
    cells = []
    for c in m.cells:
        if c.point[index] != choice:
            cells.append(c)
        else:
            terms = tuple(
                replace(term, state="unowned", sources=(), target=None) for term in c.terms
            )
            cells.append(replace(c, terms=terms))
    return replace(m, cells=tuple(cells), identity=digest(["withheld", m.identity, index, choice]))


def budgets():
    """Withhold a single non-control factor value in each task, then restore it."""
    counts = {str(n): Counter() for n in LIMITS}
    examples = {str(n): [] for n in LIMITS}
    losses = {str(n): [] for n in LIMITS}
    for key, v in parse_json(order.CALIBRATION.read_text("utf8"))["tasks"].items():
        faults = set(map(tuple, v["parent"]["contradictions"]))
        m = tickets.get(key).mandate
        anchor = {m.cells[0].point}
        now = next_points(m, anchor, anchor, max(LIMITS))
        for j, (_, values) in enumerate(parse_json(m.axes)):
            for h in range(1, len(values)):
                before = hide(m, j, h)
                plan = policy.schedule(before, m, max(LIMITS))
                original = plan.original
                chosen = original + plan.addition
                check(
                    original == tuple(next_points(before, anchor, anchor, max(LIMITS))),
                    "old agenda was not kept",
                )
                for limit in LIMITS:
                    old = bool(faults.intersection(original[:limit]))
                    fresh = bool(faults.intersection(now[:limit]))
                    kept = bool(faults.intersection(chosen[:limit]))
                    check(not old or kept, "lost a previously observed witness")
                    k = str(limit)
                    counts[k].update(
                        n=1,
                        prior=int(old),
                        reranked=int(fresh),
                        protected=int(kept),
                        prior_lost_on_rerank=int(old and not fresh),
                        prior_lost_on_protected=0,
                        missed_if_protected=int(fresh and not kept),
                        missed_if_reranked=int(kept and not fresh),
                        inputs_reranked=len(now[:limit]),
                        inputs_protected=len(chosen[:limit]),
                    )
                    if old and not fresh:
                        examples[k].append([key, j, h])
                    if fresh and not kept:
                        losses[k].append([key, j, h])
    return {"limits": counts, "lost_on_rerank": examples, "opportunities_missed": losses}


def actual(engine):
    before = boundary.scope("none")
    after = boundary.scope("declared")
    cases = {}
    plan = policy.schedule(before, after, 24)
    for k, f in boundary.candidates().items():
        if engine:
            engine.key = "d048." + k
            engine.stage = "priority"

        def observe(stage, points):
            return boundary.inputs(f, points, stage, engine)

        d = policy.run(before, after, revision(f), observe)
        policy.verify(before, after, revision(f), d)
        cases[k] = {
            **{x: d[x] for x in ("verdict", "veto", "residual", "cells")},
            "region": d["history"][-1]["region"],
            "visited": sum(h["review"]["inputs"] - 1 for h in d["history"]),
            "history": digest(d["history"]),
        }
    return {
        "original": [list(p) for p in plan.original],
        "extra": [list(p) for p in plan.addition],
        "reports": cases,
    }


def run(create=False, engine=None):
    out = {
        "scope": text_hash(boundary.REPLAY),
        "calibration": text_hash(order.CALIBRATION),
        "postmortem": actual(engine),
        "historical": budgets(),
    }
    publish_or_check(FILE, out, create and not engine)
    if engine:
        publish_or_check(BROWSER, {"report": text_hash(FILE), **engine.report()}, create)
    print(out["postmortem"])
    print(out["historical"]["limits"])


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    p.add_argument("--browser", action="store_true")
    args = p.parse_args()
    if args.browser:
        from checks.engineering_v8 import browser

        with browser() as (_, v8):
            run(args.create, Engines(v8))
    else:
        run(args.create)
