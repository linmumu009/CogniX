"""Deliver first. Price optional challenges. Then issue all queued orders together."""

from __future__ import annotations

from copy import deepcopy
from typing import Iterable

from concepts.task import Task
from decision_agent.model import fields, integer, names
from inquiry.records import check
from .doubt import Audit, Order, Predictor
from .features import Data
from .learning import Laboratory
from .record import digest


class Inspection:
    """Consume a minimal prefix of an order; forecasts never enter Task.result."""

    def __init__(self, t: Task, rule: Predictor | None, use: bool):
        self.t = t
        self.order = Order.build(t, rule)
        self.use = use
        self.read: dict[int, int] = {}
        self.spent = 0
        self.conflicts: list[Data] = []

    def next(self) -> int | None:
        if "answer" in self.t.result(self.read):
            return None
        order = self.order.preferred if self.use and not self.conflicts else self.order.cheap
        return next(i for i in order if i not in self.read)

    def add(self, y: int) -> None:
        i = self.next()
        check(i is not None and type(y) is int and y in (0, 1), "invalid assigned reading")
        assert i is not None
        check(
            self.t.ids[i] not in self.t.blocked and self.spent + self.t.costs[i] <= self.t.budget,
            "unauthorized reading",
        )
        self.read[i] = y
        self.spent += self.t.costs[i]
        if self.order.forecast and self.order.forecast[i] != y:
            self.conflicts.append(
                {"item": self.t.ids[i], "predicted": self.order.forecast[i], "actual": y}
            )

    def result(self) -> Data:
        check(self.next() is None, "incomplete delivery")
        return {
            **self.t.result(self.read),
            "scope": self.t.scope,
            "spent": self.spent,
            "readings": [[self.t.ids[i], y] for i, y in self.read.items()],
            "use": self.use,
            "conflicts": deepcopy(self.conflicts),
        }


class Campaign:
    """A queue is released as a single batch, with no cross-assignment feedback."""

    def __init__(
        self,
        study: Laboratory | None,
        task: Data,
        *,
        policy: str = "value",
        receipts: Iterable[Data] = (),
    ):
        fields(task, "campaign", "present queue audit budget hazard")
        self.present = Task.read(task["present"])
        raw = task["queue"]
        check(isinstance(raw, list) and len(raw) <= 64, "queue must have at most 64 assignments")
        self.queue = [Task.read(t) for t in raw]
        all_jobs = [self.present, *self.queue]
        check(
            len({t.scope for t in all_jobs}) == len(all_jobs)
            and len({t.criterion for t in all_jobs}) == 1,
            "repeated task or mixed criteria",
        )
        ids = names(task["audit"], "audit")
        check(ids <= set(self.present.ids) and len(ids) <= 12, "audit outside menu")
        self.budget = integer(task["budget"], "audit budget")
        hazard = task["hazard"]
        check(
            isinstance(hazard, list)
            and len(hazard) == 2
            and all(type(n) is int for n in hazard)
            and 0 < hazard[0] < hazard[1] <= 10000,
            "invalid uncertainty",
        )
        check(policy in ("value", "never", "always", "blank"), "unsupported control")
        self.policy = policy
        self._blocked = None
        for t in all_jobs:
            if t.blocked or t.reserve({}) > t.budget:
                self._blocked = {
                    "status": "blocked",
                    "scope": t.scope,
                    "reason": "permission" if t.blocked else "budget",
                }
                break
        rule = None
        tip = None
        if study is not None:
            check(all(t.scope != study.scope for t in all_jobs), "source scope reused")
            tip = study.result()["tip"]
            if study.criterion == self.present.criterion and study.rule and policy != "blank":
                if min(len(t.columns) for t in all_jobs) >= study.rule.minimum:
                    rule = study.rule
        self._tip = digest(["campaign-v1", tip, task, policy])
        self._study = study
        self._parent = tip
        self._rule = rule
        self._delivery = Inspection(self.present, rule, rule is not None)
        self._audit: Audit | None = None
        self._hazard = (hazard[0], hazard[1])
        self._allowed = tuple(i for i, k in enumerate(self.present.ids) if k in ids)
        self._probed: dict[int, int] = {}
        self._fee = 0
        self._orders: list[Data] | None = None
        self._pending: Data | None = None
        self._receipts: list[Data] = []
        self._decisions: list[Data] = []
        for receipt in receipts:
            self.receive(receipt)

    def _plan(self) -> Data:
        if self._rule is None:
            return {
                "status": "stop",
                "reason": "no_verified_rule",
                "modes": [False] * len(self.queue),
            }
        if self._audit is None:
            self._audit = Audit(self._rule, self.present, self.queue, self._allowed, self._hazard)
        return self._audit.plan(
            {**self._delivery.read, **self._probed}, self.budget - self._fee, self.policy
        )

    def _decide(self) -> Data:
        if self._blocked:
            return self._blocked
        i = self._delivery.next()
        if i is not None:
            return {"status": "deliver", "item": self.present.ids[i], "cost": self.present.costs[i]}
        plan = self._plan()
        result: Data = {"delivery": self._delivery.result(), "audit": plan}
        if plan["status"] == "ask":
            return {**result, "status": "audit", "item": plan["item"], "cost": plan["cost"]}
        if self._orders is None and self.queue:
            return {
                **result,
                "status": "dispatch",
                "assignments": [
                    {"scope": t.scope, "use": use} for t, use in zip(self.queue, plan["modes"])
                ],
            }
        outputs = self._orders or []
        retire = plan["status"] == "withdrawn" or any(t["conflicts"] for t in outputs)
        support = None
        if self._audit:
            readings = [
                (self.present.words[i], v)
                for i, v in {**self._delivery.read, **self._probed}.items()
            ]
            for job, receipt in zip(self.queue, outputs, strict=True):
                lookup = dict(zip(job.ids, job.words))
                readings.extend((lookup[k], v) for k, v in receipt["readings"])
            support = self._audit.support(readings)
            check(support["original"] != retire, "inconsistent deployment")
        return {
            **result,
            "status": "settled",
            "support": support,
            "queue": outputs,
            "retired": retire,
            "delivery_spent": self._delivery.spent + sum(t["spent"] for t in outputs),
            "total": self._delivery.spent + sum(t["spent"] for t in outputs) + self._fee,
        }

    def decide(self) -> Data:
        if self._study:
            check(self._parent == self._study.result()["tip"], "stale study")
        if self._pending is None:
            state = {
                **self._decide(),
                "audit_spent": self._fee,
                "audit_remaining": self.budget - self._fee,
            }
            if state["status"] not in ("settled", "blocked"):
                state["ticket"] = digest([self._tip, state])
            self._pending = state
        return deepcopy(self._pending)

    def assignments(self) -> list[Inspection]:
        current = self.decide()
        check(current["status"] == "dispatch", "orders have not been committed")
        return [
            Inspection(t, self._rule, order["use"])
            for t, order in zip(self.queue, current["assignments"])
        ]

    def receive(self, receipt: Data) -> None:
        state = self.decide()
        mode = state["status"]
        check(mode in ("deliver", "audit", "dispatch"), "nothing payable")
        fields(receipt, "receipt", "ticket prefixes" if mode == "dispatch" else "ticket value")
        check(receipt["ticket"] == state["ticket"], "stale action or changed grant")
        if mode == "dispatch":
            prefixes = receipt["prefixes"]
            check(
                isinstance(prefixes, list) and len(prefixes) == len(self.queue),
                "missing assignments",
            )
            outputs = []
            for worker, values in zip(self.assignments(), prefixes):
                check(isinstance(values, list), "missing readings")
                for y in values:
                    worker.add(y)
                outputs.append(worker.result())
            self._orders = outputs
        elif mode == "deliver":
            self._delivery.add(receipt["value"])
        else:
            t = self.present
            j = t.ids.index(state["item"])
            v = receipt["value"]
            check(
                j in self._allowed
                and j not in self._delivery.read
                and j not in self._probed
                and self._fee + t.costs[j] <= self.budget,
                "unavailable experiment",
            )
            check(type(v) is int and v in (0, 1), "bad audit reading")
            self._probed[j] = v
            self._fee += t.costs[j]
            self._decisions.append(state["audit"])
        self._receipts.append(deepcopy(receipt))
        self._tip = digest([self._tip, receipt])
        self._pending = None

    def result(self) -> Data:
        return {
            **self.decide(),
            "probes": [[self.present.ids[i], v] for i, v in self._probed.items()],
            "audit_history": deepcopy(self._decisions),
            "receipts": deepcopy(self._receipts),
            "tip": self._tip,
        }
