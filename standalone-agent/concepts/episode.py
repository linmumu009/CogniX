"""One delivery, followed only by experiments covered by a separate allowance."""

from __future__ import annotations

from copy import deepcopy
from typing import Iterable

from decision_agent.model import fields
from inquiry.agent import stamp
from inquiry.records import check

from .agent import Book
from .machines import Data
from .research import grant


class Episode:
    """The operator supplies a bit for the requested item or controlled word only."""

    def __init__(
        self,
        book: Book,
        task: Data,
        *,
        widths: list[int] | None = None,
        budget: int = 0,
        receipts: Iterable[Data] = (),
    ):
        check(book.available, "当前经验记录已满")
        allowed = [] if widths is None else widths
        # Validate the grant even when no research is currently needed.
        grant(allowed, budget)
        self._source = book
        self._parent = book.version
        self._book = book.fork()
        self._session = self._book.start(task)
        self._card = deepcopy(task)
        self._criterion = task["criterion"]
        self._widths = sorted(allowed)
        self._budget = budget
        self._used = 0
        self._chain = stamp(["episode-v1", self._parent, task, self._widths, budget])
        self._receipts: list[Data] = []
        self._delivery: Data | None = None
        self._trials: list[Data] = []
        self._proposal: Data | None = None
        self._stop: Data | None = None
        for receipt in receipts:
            self.receive(receipt)

    def _fresh(self) -> None:
        check(self._source.version == self._parent, "原经验已变化，旧会话已失效")

    def decide(self) -> Data:
        self._fresh()
        info: Data = {"research_spent": self._used, "research_remaining": self._budget - self._used}
        if self._stop is not None:
            return deepcopy(
                {**info, "status": "settled", "delivery": self._delivery, "stop": self._stop}
            )
        state = self._session.decide()
        channel = "delivery" if self._proposal is None else "research"
        if state["status"] != "ask":
            return {**info, "channel": channel, **state}
        question = state["question"]
        row = next(r for r in self._card["items"] if r["id"] == question["item"])
        question["input"] = row["x"]
        question["ticket"] = stamp([self._chain, question["ticket"]])
        info.update(state)
        info["channel"] = channel
        if self._proposal is not None:
            info["proposal"] = deepcopy(self._proposal)
            info["delivery"] = deepcopy(self._delivery)
        return info

    def receive(self, receipt: Data) -> None:
        fields(receipt, "receipt", "ticket value")
        state = self.decide()
        check(state["status"] == "ask", "没有待核对的问题")
        q = state["question"]
        check(receipt["ticket"] == q["ticket"], "任务或研究许可变化，回执失效")
        local = self._session.decide()["question"]["ticket"]
        self._session.receive({"ticket": local, "value": receipt["value"]})
        self._chain = stamp([self._chain, receipt])
        self._receipts.append(deepcopy(receipt))
        if self._proposal is not None:
            self._used += q["cost"]
        if self._session.decide()["status"] != "settled":
            return
        report = self._session.result()
        self._book.commit(self._session)
        if self._proposal is None:
            self._delivery = report
        else:
            self._trials.append({"proposal": self._proposal, "report": report})
        self._advance()

    def _advance(self) -> None:
        # Never borrow from the user's inspection budget. Each research width
        # can be used at most once within this episode, even after a revision.
        if not self._book.available or not self._widths or not self._budget:
            self._stop = {
                "status": "idle",
                "reason": "record_full" if not self._book.available else "no_remaining_grant",
            }
            return
        scope = "experiment-" + stamp([self._chain, self._book.version])
        offer = self._book.propose(self._criterion, scope, self._widths, self._budget - self._used)
        if offer["status"] != "propose":
            self._stop = offer
            return
        self._proposal = offer
        self._card = offer["task"]
        self._widths.remove(len(self._card["fields"]))
        self._session = self._book.start(self._card)

    def result(self) -> Data:
        return {
            **self.decide(),
            "experiments": deepcopy(self._trials),
            "receipts": deepcopy(self._receipts),
            "memory": self._book.inspect(self._criterion),
        }

    def completed(self) -> Book:
        self._fresh()
        check(self._stop is not None, "本轮尚未完成，请用回执恢复")
        return self._book.fork()
