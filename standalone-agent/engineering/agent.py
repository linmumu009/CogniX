"""Engineering adapter for the standalone planner. It has no grading API."""

from __future__ import annotations

from decision_agent import Problem, Planner
from .runner import Data


def decide(status: str, seen: bool, left: int) -> Data:
    """Find the shortest safe path to a trustworthy disposition, not to a correct patch.

    A submitted patch still needs independent evaluation. A negative verification
    is a useful disposition too: only then can we ask for a new repair.
    """
    if status == "submitted":
        return {"choice": "close"}
    if status not in ("absent", "written", "unknown", "needs_full_verification"):
        return {"choice": "model" if seen else "read"}
    facts = [] if status == "unknown" else ["absent" if status == "absent" else "written"]
    possibilities = facts or ["absent", "written"]

    def step(op: str, requires: list[str], outcomes: list[Data]) -> Data:
        return {
            "id": op,
            "kind": "change" if op == "retry" else "observe",
            "cost": 1,
            "permissions": ["copy"],
            "requires": requires,
            "sources": ["receipt"],
            "outcomes": outcomes,
        }

    moves = [
        step("verify", ["written"], [{"label": "tested", "add": ["tested"]}]),
        step("retry", ["absent"], [{"label": "retried", "add": ["tested"]}]),
    ]
    if not facts:
        moves.append(
            step("status", [], [{"label": p, "cases": [p], "add": [p]} for p in possibilities])
        )
    problem = Problem.read(
        {
            "scope": "engineering",
            "cases": possibilities,
            "budget": left,
            "permissions": ["copy"],
            "trusted": ["receipt"],
            "initial": facts,
            "actions": moves,
            "goals": [{"id": "decision", "evidence": [["tested"]]}],
        }
    )
    report = Planner(problem).decide(problem.start, left)
    return {"choice": report["choice"] or "stop", "minimum": report["minimum"]}


class Agent:
    def __init__(self, inline: bool):
        self.seen = inline
        self.status = "initial"
        self.history: list[tuple[Data, Data]] = []
        self.choices: list[Data] = []

    def next(self, left: int) -> str:
        choice = decide(self.status, self.seen, left)
        self.choices.append(choice)
        return str(choice["choice"])

    def receive(self, plan: Data, reply: Data) -> None:
        self.status = reply["status"]
        self.history.append((plan, reply))
        if self.status == "read":
            self.seen = True
        elif self.status in ("failed", "rejected"):
            self.seen = False
