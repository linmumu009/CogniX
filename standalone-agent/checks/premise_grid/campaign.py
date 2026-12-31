"""Exactly one live port, matched discovery and rechecks. No reference table or scoring access."""

from dataclasses import dataclass

from checks.engineering.ledger import check
from checks.premises.campaign import Calls
from checks.premises.tasks import build
from checks.premise_paths.campaign import finish
from discovery.record import digest, encode
from engineering.bridge import safe
from engineering.workspace import revision
from premise_agent.bench import Bench, MODULE
from premise_agent.propose import apply, port
from premise_agent.review import investigate
from premise_finite import contrast
from .catalog import PORTS, get


@dataclass(frozen=True)
class Trial:
    key: str
    task: str
    first: str

    def describe(self):
        return dict(
            key=self.key,
            task=self.task,
            first=self.first,
            package=PORTS[self.task].package,
            binding=get(self.task).binding(),
        )


def schedule():
    order = sorted(PORTS, key=lambda k: digest(["finite-v1", k]))
    return [Trial(f"g{i:03}", k, "joint" if i % 2 else "fixed") for i, k in enumerate(order, 1)]


def task(t, engine=None):
    q = PORTS[t.task]
    if engine:
        engine.key = t.key
    return Bench(get(t.task), build(q.package, q.legacy), engine)


def fresh(bench, code, updated, readings, witness):
    """Witness and control are from this arm alone. Prior readings here are not repair inputs."""
    previous = [z["input"] for z in readings]
    additional = {}
    for name, point in (("cover", None), ("neighborhood", witness)):
        additional[name] = contrast(bench, code, updated, previous, point)
    return additional


def study(t, request, contract, engine=None):
    bench = task(t, engine)
    job = bench.job
    calls = Calls(t.key, contract, request)
    draft, reason = apply(job.legacy, calls.send("draft", "port")(port(job)))
    row = dict(
        trial=t.describe(),
        contract=contract,
        calls=calls.calls,
        uses=calls.uses,
        initial={"draft": reason},
        review={},
        paths={},
    )
    codes = {}
    if draft is None:
        return row, codes
    codes["start"] = draft
    row["initial"].update(revision=revision({MODULE: draft}), public=bench.green(draft))
    if any(r["state"] != "same" for r in row["initial"]["public"]):
        return row, codes

    reviews = investigate(
        bench,
        job.legacy,
        draft,
        [],
        calls.send("proposal", "probe"),
        ("fixed", "local", "joint", "model"),
    )
    reviews["cover"] = contrast(bench, job.legacy, draft)
    row["review"] = reviews
    for k in [t.first, "joint" if t.first == "fixed" else "fixed"]:
        view = reviews[k]
        outcome = {"reason": "keep", "steps": {}, "cells": 0}
        if view["proof"]:
            outcome, updated = finish(bench, draft, view, calls.send(k + ".repair", "repair"))
            if updated:
                codes[k] = updated
            if outcome["reason"] == "eligible":
                follow = outcome["steps"]["follow"]
                follow.update(
                    fresh(
                        bench,
                        draft,
                        updated,
                        view["measurements"],
                        view["proof"]["repeat"]["input"],
                    )
                )
                # This diagnosis uses the original program. It never authorizes a different input.
                for f in follow.values():
                    if f["proof"]:
                        x = f["proof"]["repeat"]["input"]
                        f["prior"] = bench.read(draft, [x], "grid.prior")[0]
        row["paths"][k] = outcome
    check(safe(row), "unsafe record")
    return row, codes


def replay(t, row, engine=None):
    remaining = dict(enumerate(row["calls"]))

    def ask(key, stage, index, q):
        check(key == t.key and index == 0, "bad replay")
        item = remaining.pop(stage)
        return {k: item[k] for k in ("us", "debit", "reply")}

    rebuilt, codes = study(t, ask, row["contract"], engine)
    check(not remaining and encode(row) == encode(rebuilt), "different run " + t.key)
    return codes
