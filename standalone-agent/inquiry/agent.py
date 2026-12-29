"""One public task and an append-only sequence of simulated replies. No oracle import."""

from __future__ import annotations

import hashlib
import json
from copy import deepcopy
from typing import Callable, Iterable

from decision_agent.model import fields, integer, name

from .contrast import contrast
from .memory import retain
from .probe import probe
from .records import Data, check, review
from .screen import screen


def stamp(data: object) -> str:
    text = json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(text.encode("utf8")).hexdigest()


class Inquiry:
    """Only a proposed next question may acquire a reading. Replay is deterministic."""

    def __init__(self, task: Data) -> None:
        check(isinstance(task, dict), "任务应为 JSON 对象")
        self._task = deepcopy(task)
        self.scope = name(task.get("scope"), "scope")
        self.kind = name(task.get("task"), "task")
        self._step: Callable[[Data, dict[str, int], int], Data] | None = None
        self._seen: dict[str, int] = {}
        self._history: list[Data] = []
        self._spent = 0
        self._chain = stamp(task)
        self._pending: Data | None = None
        if self.kind == "review" and "vary" in task:
            self._step = contrast
            self._budget = integer(task.get("budget"), "budget")
        elif self.kind == "review":
            self._pending = review(self._task)
        elif self.kind == "retain":
            self._pending = retain(self._task)
        elif self.kind in ("probe", "screen"):
            self._step = probe if self.kind == "probe" else screen
            self._budget = integer(task.get("budget"), "budget")
            if not isinstance(self._task.get("seen"), dict):
                raise ValueError("需要初始读数表 seen")
            self._seen = self._task["seen"]
        else:
            raise ValueError("task 需为 review、retain、probe 或 screen")

    def decide(self) -> Data:
        if self._pending is None:
            assert self._step is not None
            left = self._budget - self._spent
            decision = self._step(self._task, self._seen, left)
            if decision["status"] == "ask":
                q = decision["question"]
                assert 0 < q["cost"] <= left and q["input"] not in self._seen
                q["ticket"] = stamp([self._chain, q])
            self._pending = {**decision, "remaining": left}
        return deepcopy(
            {**self._pending, "scope": self.scope, "task": self.kind, "spent": self._spent}
        )

    def receive(self, receipt: Data) -> None:
        fields(receipt, "receipt", "ticket value")
        before = self.decide()
        check(before["status"] == "ask", "没有可执行的待答问题")
        q = before["question"]
        check(receipt["ticket"] == q["ticket"], "回执与当前任务、顺序或问题不符")
        y = receipt["value"]
        check(type(y) is int and y in (0, 1), "模拟回执只能为整数 0 或 1")
        self._history.append({"before": before, "reply": y})
        self._seen[q["input"]] = y
        self._spent += q["cost"]
        self._chain = stamp([self._chain, receipt])
        self._pending = None

    def result(self) -> Data:
        return {**self.decide(), "history": deepcopy(self._history)}


def replay(task: Data, receipts: Iterable[Data]) -> Data:
    session = Inquiry(task)
    for receipt in receipts:
        session.receive(receipt)
    return session.result()


def inquire(task: Data, readings: Iterable[int] = ()) -> Data:
    """Convenience for an operator playing the environment in a simulation."""
    session = Inquiry(task)
    for y in readings:
        before = session.decide()
        check(before["status"] == "ask", "已有终局或未获准观察，不能再输入读数")
        session.receive({"ticket": before["question"]["ticket"], "value": y})
    return session.result()
