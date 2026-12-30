"""Unchanged agent, a new historical cohort and a separate single-call control."""
from __future__ import annotations

from dataclasses import dataclass, asdict
from time import perf_counter_ns
from checks.engineering.ledger import check
from checks.responsibility.campaign import debit
from discovery.record import digest
from engineering.bridge import safe
from engineering.runner import failures
from engineering.workspace import revision, patch
from responsibility.agent import Agent, ARMS, materialize
from responsibility.proposals import implementation, question, visible, CHANGE, PATCH
from . import source, tickets, runtime

ARMS_ALL = (*ARMS, "short")
LABELS = ("initial", *ARMS_ALL)


@dataclass(frozen=True)
class Trial:
    index: int
    wave: int
    name: str
    start: str
    early: bool
    short_first: bool

    @property
    def key(self):
        return f"h{self.index:03}"

    def describe(self):
        return {
            **asdict(self),
            "key": self.key,
            "project": source.CASES[self.name][0],
            "panel": "fresh" if self.start == "sample" else "historical",
        }


def schedule():
    plan = []
    positions = sorted(source.CASES, key=lambda k: digest(["historical-pair", k]))
    for wave in range(3):
        for name in sorted(positions, key=lambda k: digest(["schedule", wave, k])):
            i = positions.index(name)
            start = ("fault", "control", "sample")[(i + wave) % 3]
            early = (i % 2 == 0) != (start == "control")
            short_first = (i // 2 % 2 == 0) != (start == "control")
            plan.append(Trial(len(plan) + 1, wave + 1, name, start, early, short_first))
    return plan


def directly(change):
    return question(
        "The current patch passes existing acceptance. Review it against the request and caller. "
        "If a concrete defect remains, fix it in this one response. Otherwise submit edits=[]. "
        "Preserve correct behavior. Do not add new requirements.\n" + PATCH + visible(change),
        CHANGE,
        "Submit only necessary edits or an empty list.",
    )


def review_short(c, model, lab):
    # Only the short request goes to the model. Reuse the same one-candidate public
    # guard as reading. No prompt or receipt from a different mechanism is consulted.
    plan = model("repair", directly(c))
    choice = (
        "keep"
        if plan.get("edits") == []
        else "repair"
        if isinstance(plan.get("edits"), list)
        else "unavailable"
    )
    r, out = Agent(
        c, "reading", lambda *_: plan, lab, reading={"recommend": choice, "reason": "edits"}
    ).run()
    r["arm"] = "short"
    return r, out


def play(trial, ask, contract, engine=None, timing=None):
    t = tickets.get(trial.name)
    row = {"trial": trial.describe(), "contract": contract, "calls": [], "arms": {}, "times": {}}
    copies = {}
    counts = dict.fromkeys(LABELS, 0)

    def request(arm):
        def send(purpose, q):
            n = counts[arm]
            check(arm != "public" and n < (3 if arm == "discover" else 1), "arm allowance")
            check(
                safe(q) and q["input"][0]["content"].startswith("Maintenance ticket\n"),
                "unscoped request",
            )
            stage = LABELS.index(arm)
            receipt = ask(trial.key, stage, n, q)
            check(
                safe(receipt) and receipt["debit"] == debit(trial.key, stage, n, q, contract),
                "foreign receipt",
            )
            row["calls"].append({"arm": arm, "purpose": purpose, **receipt})
            counts[arm] += 1
            return receipt["reply"].get("plan", {})

        return send

    def measure(label, fn):
        started = perf_counter_ns()
        value = fn()
        us = (perf_counter_ns() - started) // 1000 if timing is None else timing[label]
        check(type(us) is int and us >= 0, "bad duration")
        row["times"][label] = us
        return value

    def lab():
        return runtime.lab(engine)

    def start():
        if trial.start != "sample":
            return tickets.paired(trial.name, trial.start == "fault")
        plan = request("initial")("generate", implementation(t.change(t.base)))
        try:
            changed = patch(t.base, plan.get("edits"))
        except ValueError as e:
            row["not_admitted"] = str(e)
            return None
        f = materialize(t.base, changed)
        copies["candidate"] = f
        row["candidate"] = revision(f)
        row["screening"] = lab().check(f, t.public)
        if failures(row["screening"]):
            row["not_admitted"] = "initial_failure"
            return None
        return f

    files = measure("initial", start)
    if files is None:
        return row, copies
    c = t.change(files)
    copies["initial"] = files
    row.update(initial=revision(files), binding=c.binding())
    order = ["fixed", "discover"] if trial.early else ["discover", "fixed"]
    order.insert(0 if trial.short_first else len(order), "short")

    def apply(arm):
        if arm == "short":
            return review_short(c, request(arm), lab())
        args = {}
        if arm == "fixed":
            args["fixed"] = t.fixed.copy()
        if arm == "reading":
            design = next(a for a in row["calls"] if a["purpose"] == "design")
            args["reading"] = design["reply"].get("plan", {})
        return Agent(c, arm, request(arm), lab(), **args).run()

    for arm in ("public", *order, "reading"):
        if engine:
            engine.stage = arm
        r, final = measure(arm, lambda: apply(arm))
        check(r["binding"] == row["binding"] and r["initial"] == row["initial"], "different starts")
        row["arms"][arm] = r
        copies[arm] = final
    return row, copies
