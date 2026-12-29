"""Each competitor gets a fresh exporter and copy. No contender owns the grading rule."""

from __future__ import annotations

import json
from pathlib import Path
from time import perf_counter_ns
from typing import Any

from checks.study_audit import check_copy
from copy_agent.files import Data, Refusal, require
from proposal_agent.bench import Pair
from proposal_agent.experiment import checked_tree, expand, publish
from proposal_agent.ledger import Ledger, create
from proposal_agent.rules import (
    Experiment,
    Rejected,
    Rule,
    consistent,
    contradiction,
    examine,
    revise,
)

from .broker import Book, contains, elapsed, native_text, question
from .domain import correction, prompt, syntax, unpack
from .native import CLIENTS, run
from .wire import encode, gateway, probe_name

ARMS = ("simple", "plain", "checked", *CLIENTS)


def keys(rule: Rule) -> list[int]:
    return list(rule.groups + rule.order)


def edit(card: Data, rule: Rule) -> list[int]:
    k, x = card["edit"]
    if k == 1:
        return list(rule.order)
    if k == 3:
        return [*keys(rule)[:-1], -keys(rule)[-1]]
    if k == 4:
        return [x, *rule.order]
    raise ValueError("unknown edit")


def simple(card: Data) -> list[Any]:
    """A specialized deterministic competitor. Only the public table is used."""
    a, b = consistent(card)
    where = [i for i, (u, v) in enumerate(zip(keys(a), keys(b), strict=True)) if u != v]
    if len(where) != 1:
        return []
    j = where[0]
    first, other = keys(a)[j] - 1, keys(b)[j] - 1
    left = [0] * len(card["rows"][0])
    right = left.copy()
    if j < len(a.groups):
        right[other] = 1
    else:
        left[other] = 1
        right[first] = 1
    return [keys(a), keys(b), [left, right], edit(card, a)]


class Trial:
    def __init__(self, folder: Path, task: Pair, case: Data, arm: str):
        self.arm = arm
        self.case = case
        self.card = task.card
        self.prompt = prompt(self.card)
        self.world = task.arms[case["side"]]
        self.folder = folder
        scope = {"case": case, "arm": arm, "task": task.seal()}
        self.ledger = Ledger(create(folder, scope), scope)
        self.calls: list[Data] = []
        self.history: list[tuple[str, Data]] = []
        self.experiment: Experiment | None = None
        self.facts: list[int] = []
        self.raw: list[Any] = []
        self.final: list[Any] | None = None
        self.error = ""
        self.attempts = 0
        self.decision_us = 0
        self.reasons: list[int] = []
        self.last: Data = {}
        self.protocol: list[str] = []
        self.start = perf_counter_ns()

    def receive(self, plan: list[Any]) -> Data:
        """Resources and shape checks always apply. Only the pre-debit test varies."""
        start = perf_counter_ns()
        self.attempts += 1
        require(self.attempts <= 2 and self.experiment is None, "multiple probe charges")
        try:
            exp = syntax(self.card, plan)
            if self.arm == "checked":
                exp = examine(self.card, expand(self.card, plan))
        except Rejected as fault:
            code = fault.reason[0]
            self.reasons.append(code)
            self.decision_us += elapsed(start)
            return {"objection": correction(code), "reason": code}
        self.decision_us += elapsed(start)
        self.raw = plan
        self.experiment = exp
        self.ledger.note("prediction", plan=plan, forecasts=exp.forecasts)
        self.ledger.note("debit", cost=1)
        self.facts = self.world.measure(exp.probe)
        self.ledger.note("reading", actual=self.facts)
        if self.arm == "checked":
            start = perf_counter_ns()
            possible = consistent(self.card)
            remaining = [r for r in possible if r.predict(exp.probe) == self.facts]
            self.ledger.note(
                "belief",
                remaining=[keys(r) for r in remaining],
                withdrawn=[keys(r) for r in possible if r not in remaining],
                witness=contradiction(exp.forecasts[0], self.facts),
            )
            self.decision_us += elapsed(start)
        return {"actual": self.facts, "forecasts": exp.forecasts}

    def tool(self, body: Data) -> Data:
        require(
            self.last.get("kind") == "probe" and body == {"plan": encode(self.last["value"])},
            "trial tool input changed",
        )
        result = self.receive(self.last["value"])
        self.history.append((body["plan"], result))
        self.last = {}
        return result

    def ask(self, book: Book, system: str) -> Data:
        require(
            not self.last and not self.error and len(self.calls) < 3, "unsettled or exhausted turn"
        )
        tag = self.arm if self.arm in CLIENTS else "paired"
        payload = question(
            self.prompt, self.history, system, self.experiment is None and self.attempts < 2
        )
        event = book.ask(f'{self.case["id"]}/{tag}', len(self.calls) + 1, payload)
        self.calls.append(event)
        self.last = event["reply"]
        if "error" in self.last:
            self.error = self.last["error"]
            return {"text": "[]"}
        if self.last["kind"] == "probe":
            require(bool(payload["name"]), "experiment limit")
            return {"plan": encode(self.last["value"])}
        return {"text": encode(self.last["value"])}

    def direct(self, book: Book) -> None:
        while len(self.calls) < 3 and self.attempts < 2:
            output = self.ask(book, "")
            if "plan" in output:
                self.tool(output)
                if self.experiment is None and self.attempts == 2:
                    self.error = "rejected"
                    return
                if self.experiment is not None:
                    self.ask(book, "")
                else:
                    continue
            if not self.error and self.last["kind"] == "final":
                self.final = self.last["value"]
            return

    def deterministic(self) -> None:
        t = perf_counter_ns()
        plan = simple(self.card)
        self.decision_us += elapsed(t)
        self.receive(plan)
        exp = self.experiment
        if exp is None:
            return
        t = perf_counter_ns()
        witness = contradiction(exp.forecasts[0], self.facts)
        chosen = exp.other if witness[0] else exp.first
        self.final = [witness, keys(chosen), edit(self.card, chosen)]
        self.decision_us += elapsed(t)

    def native(self, book: Book, debug: bool = False) -> None:
        def handle(tag: str, body: Data) -> Data:
            try:
                require(not self.error, "stopped")
                if tag == "measure":
                    self.protocol.append("tool")
                    return self.tool(body)
                require(
                    probe_name(body) == "mcp__bench__probe" and contains(body, self.prompt),
                    "card changed",
                )
                if self.history:
                    require(contains(body, encode(self.history[-1][1])), "absent reading")
                self.protocol.append("turn")
                return self.ask(book, native_text(body))
            except (ValueError, Refusal, KeyError, TypeError):
                self.error = self.error or "protocol"
                raise

        with gateway(handle, debug=debug) as (port, key):
            status, text = run(self.arm, self.prompt, port, key, 310, debug)
        if self.error:
            return
        if status or self.last.get("kind") != "final":
            self.error = "timeout" if status == 124 else "client"
            return
        try:
            answer = json.loads(text)
            if encode(answer) == encode(self.last["value"]):
                self.final = answer
            else:
                self.error = "transcript"
        except ValueError:
            self.error = "transcript"

    def finish(self) -> Data:
        """The same postcondition applies even to a previously checked proposal."""
        check_start = perf_counter_ns()
        if elapsed(self.start) + sum(e["wall_us"] for e in self.calls if e["reuse"]) > 310_000_000:
            self.error = "timeout"
        result: Data = {
            "arm": self.arm,
            "id": self.case["id"],
            "calls": self.calls,
            "attempts": self.attempts,
            "history": self.history,
            "readings": int(self.experiment is not None),
            "final": self.final,
            "reasons": self.reasons,
            "protocol": self.protocol,
            "decision_us": self.decision_us,
            "status": self.error or "no_measurement",
            "copy": None,
            "verified": False,
        }
        if not self.error and self.experiment is not None and self.final is not None:
            try:
                exp = examine(self.card, expand(self.card, self.raw))
                belief, rule = revise(self.card, exp, self.facts, unpack(self.card, self.final))
                witness = contradiction(exp.forecasts[0], self.facts)
                require((rule != exp.tentative) == bool(witness[0]), "wrong correction")
                tree, total = checked_tree(self.world, rule)
            except Rejected as bad:
                result["status"] = "invalid_" + str(bad.reason[0])
            except Refusal:
                result["status"] = "grade"
            else:
                self.ledger.note(
                    "approval", witness=witness, belief=keys(belief), repair=keys(rule)
                )
                result.update(witness=witness, checked_pairs=total)
                copy = publish(self.ledger, "book", self.world, tree)
                rows = check_copy(self.folder, self.world, {"id": "book", "copy": copy})
                result.update(status="delivered", verified=True, copy=copy, records=rows)
        result["verify_us"] = elapsed(check_start)
        result["duration_us"] = elapsed(self.start) + sum(
            e["wall_us"] for e in self.calls if e["reuse"]
        )
        return result
