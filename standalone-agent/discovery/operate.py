"""The host may supply a single requested reading, or execute a fixed inspection prefix."""

from __future__ import annotations

from typing import Any, Callable, Protocol

from inquiry.records import check
from .agent import Session
from .record import Data

Observe = Callable[[str, str, str, str], int]


class Proposer(Protocol):
    def ask(self, task: str, ticket: str, rows: list[list[Any]]) -> Data:
        ...


def operate(session: Session, observer: Observe, provider: Proposer | None = None) -> Data:
    """The host sees questions. No hidden evaluator, measurements or code enter the planner."""
    while True:
        q = session.decide()
        kind = q["status"]
        if kind in ("settled", "blocked"):
            return session.result()
        receipt = {"ticket": q["ticket"]}
        work = session._brief["work"]["present"]
        if kind == "observe":
            receipt["values"] = [observer(q["purpose"], work["scope"], "", x) for x in q["inputs"]]
        elif kind == "propose":
            check(provider is not None, "requires a separately authorized model proposal")
            assert provider is not None
            receipt["result"] = provider.ask(work["scope"], q["ticket"], q["rows"])
        elif kind in ("deliver", "audit"):
            key = q["item"]
            x = next(r["x"] for r in work["items"] if r["id"] == key)
            receipt["value"] = observer(kind, work["scope"], key, x)
        else:
            check(kind == "dispatch", "unexpected request")
            prefixes = []
            for worker in session.assignments():
                row = []
                while (i := worker.next()) is not None:
                    y = observer("dispatch", worker.t.scope, worker.t.ids[i], worker.t.words[i])
                    worker.add(y)
                    row.append(y)
                prefixes.append(row)
            receipt["prefixes"] = prefixes
        session.receive(receipt)
