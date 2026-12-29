"""Single-owner inspection sessions and replayable, criterion-scoped experience."""

from __future__ import annotations

from copy import deepcopy
from typing import Iterable

from decision_agent.model import fields, name
from inquiry.agent import stamp
from inquiry.records import check

from .choice import choose
from .learning import Track, binding_state, bindings, diagnosis, update
from .machines import Data, projections
from .research import experiment
from .task import Task

FORMAT = "inspection-v1"


class Session:
    def __init__(self, raw: Data, prior: Track, tip: str):
        self._raw = deepcopy(raw)
        self._task = Task.read(self._raw)
        self._track = prior
        self._tip = tip
        self._chain = stamp([tip, self._raw])
        self._read: dict[int, int] = {}
        self._receipts: list[Data] = []
        self._history: list[Data] = []
        self._spent = 0
        self._pending: Data | None = None
        self._plan: Data | None = None
        if prior.candidate is not None:
            mask = projections(self._task.words)[prior.candidate][0]
            self._plan = {key: (mask >> i) & 1 for i, key in enumerate(self._task.ids)}

    def _branch(self, i: int, value: int) -> Data:
        t = self._task
        measured = {**self._read, i: value}
        result = t.result(measured)
        return {
            "bounds": result["bounds"],
            "settled": "answer" in result,
            "reserve": 0 if "answer" in result else t.reserve(measured),
            "binding": binding_state(self._track, bindings(t, self._track, measured)),
        }

    def _decide(self) -> Data:
        t = self._task
        result = t.result(self._read)
        left = t.budget - self._spent
        facts = {
            "scope": t.scope,
            "criterion": t.criterion,
            "spent": self._spent,
            "remaining": left,
            "binding": diagnosis(t, self._track, self._read),
            **result,
        }
        if "answer" in result:
            after, change = update(t, self._track, self._read)
            return {
                **facts,
                "status": "settled",
                "reserve": 0,
                "change": change,
                "next_memory": after.describe(),
            }
        if t.blocked:
            return {**facts, "status": "blocked", "reserve": None, "unavailable": sorted(t.blocked)}
        reserve = t.reserve(self._read)
        if reserve > left:
            return {**facts, "status": "over_budget", "reserve": reserve, "short": reserve - left}
        i, reason = choose(t, self._track, self._read)
        q = {
            "item": t.ids[i],
            "cost": t.costs[i],
            **reason,
            "branches": {str(y): self._branch(i, y) for y in (0, 1)},
        }
        q["ticket"] = stamp([self._chain, q])
        return {**facts, "status": "ask", "reserve": reserve, "question": q}

    def decide(self) -> Data:
        if self._pending is None:
            self._pending = self._decide()
        return deepcopy(self._pending)

    def receive(self, receipt: Data) -> None:
        fields(receipt, "receipt", "ticket value")
        state = self.decide()
        check(state["status"] == "ask", "当前没有可执行的核对请求")
        q = state["question"]
        check(receipt["ticket"] == q["ticket"], "任务、经验版本或核对顺序已变化")
        y = receipt["value"]
        check(type(y) is int and y in (0, 1), "回执必须为整数 0 或 1")
        i = self._task.ids.index(q["item"])
        check(i not in self._read and q["item"] not in self._task.blocked, "重复或禁止读取")
        check(self._spent + q["cost"] <= self._task.budget, "费用超出预算")
        self._chain = stamp([self._chain, receipt])
        self._receipts.append(deepcopy(receipt))
        self._history.append(
            {
                "question": q,
                "reply": y,
                "spent_before": self._spent,
                "binding_before": state["binding"]["state"],
            }
        )
        self._read[i] = y
        self._spent += q["cost"]
        self._pending = None

    def result(self) -> Data:
        return deepcopy(
            {
                **self.decide(),
                "initial_memory": self._track.describe(),
                "initial_forecast": self._plan,
                "readings": {self._task.ids[i]: v for i, v in self._read.items()},
                "history": self._history,
                "receipts": self._receipts,
            }
        )

    def _entry(self) -> Data:
        check(self.decide()["status"] == "settled", "任务尚未核验，不能写入经验")
        return deepcopy({"task": self._raw, "receipts": self._receipts})


class Book:
    """Persistence by replay. A supplied snapshot cannot install a trusted program."""

    def __init__(self) -> None:
        self._tip = stamp(FORMAT)
        self._tracks: dict[str, Track] = {}
        self._scopes: dict[str, str] = {}
        self._revoked: set[str] = set()
        self._events: list[Data] = []

    def inspect(self, criterion: str) -> Data:
        return deepcopy(self._tracks.get(criterion, Track()).describe())

    @property
    def version(self) -> str:
        return self._tip

    @property
    def available(self) -> bool:
        return len(self._events) < 256

    def fork(self) -> Book:
        # Entries are append-only and never exposed without a deep copy.
        other = type(self)()
        other._tip = self._tip
        other._events = self._events.copy()
        other._tracks = self._tracks.copy()
        other._revoked = self._revoked.copy()
        other._scopes = self._scopes.copy()
        return other

    def propose(self, criterion: str, scope: str, widths: list[int], budget: int) -> Data:
        """An opt-in controlled experiment. This never spends the delivery budget."""
        key = name(criterion, "criterion")
        label = name(scope, "scope")
        check(label not in self._scopes, "实验版本已使用")
        return experiment(self._tracks.get(key, Track()), key, label, widths, budget)

    def start(self, task: Data, receipts: Iterable[Data] = ()) -> Session:
        spec = Task.read(task)
        check(spec.scope not in self._scopes, "已完成的任务不能重复充当新经验")
        s = Session(task, self._tracks.get(spec.criterion, Track()), self._tip)
        for receipt in receipts:
            s.receive(receipt)
        return s

    def _append(self, event: Data) -> None:
        check(len(self._events) < 256, "单本记录最多 256 个事件")
        self._tip = stamp([self._tip, event])
        self._events.append(event)

    def _accept(self, s: Session) -> None:
        event = s._entry()
        t = s._task
        after, _ = update(t, s._track, s._read)
        self._append(event)
        self._tracks[t.criterion] = after
        self._scopes[t.scope] = t.criterion

    def commit(self, s: Session) -> None:
        check(s._tip == self._tip, "记录版本已变化，请按新版本重新核对")
        event = s._entry()
        self._accept(self.start(event["task"], event["receipts"]))

    def revoke(self, scope: str) -> None:
        # Fail closed for that measurement contract. Other contracts survive.
        check(scope in self._scopes and scope not in self._revoked, "未知或重复撤销的任务")
        key = self._scopes[scope]
        self._append({"revoke": scope})
        self._tracks[key] = Track(self._tracks[key].epoch + 1)
        self._revoked.add(scope)

    def export(self) -> Data:
        return {"format": FORMAT, "events": deepcopy(self._events), "tip": self._tip}

    @classmethod
    def load(cls, raw: Data) -> Book:
        fields(raw, "book", "format events tip")
        events = raw["events"]
        check(raw["format"] == FORMAT and isinstance(events, list) and len(events) <= 256, "记录格式无效")
        book = cls()
        for event in events:
            if isinstance(event, dict) and "revoke" in event:
                fields(event, "revoke", "revoke")
                book.revoke(name(event["revoke"], "revoke"))
            else:
                fields(event, "event", "task receipts")
                check(isinstance(event["receipts"], list), "缺少核对回执数组")
                book._accept(book.start(event["task"], event["receipts"]))
        check(raw["tip"] == book._tip, "记录已发生变化")
        return book
