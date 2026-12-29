"""Retrospective check on a former blind spot. No credit toward the prospective gate."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path

from concepts.machines import Machine, programs
from concepts.task import Task
from discovery.campaign import Inspection
from discovery.doubt import Audit
from discovery.record import Data, load
from decision_agent.model import parse_json
from ..concepts.cases import law
from ..concepts.oracle import require
from ..concepts.streams import streams
from ..concepts.study import digest
from .oracle import verify


@dataclass(frozen=True)
class Past:
    program: Machine
    minimum: int = 1

    @property
    def table(self) -> tuple[int, ...]:
        return self.program.output

    def code(self, x: str) -> int:
        v = 0
        for ch in x:
            v = self.program.step[v][int(ch)]
        return v

    def predict(self, x: str) -> int:
        return self.program.run(x)


def run() -> Data:
    directory = Path(__file__).parents[1] / "concepts"
    seed = load(directory / "sealed.json")["rounds"]["A"]["seed"]
    stream = list(streams(seed))[13]
    r = parse_json((directory / "round-A-streams.jsonl").read_text("utf8").splitlines()[13])
    require(digest(stream) == r["materials"], "stale stream")
    at = stream["switch"]
    key = next(
        m for step, n, kind, state, m, y in r["experiments"] if step < at and state == "validated"
    )
    rule = Past(next(p for p in programs() if p.key == key))

    def observe(x: str) -> int:
        return law(stream["second"], x)

    steps: list[Data] = []
    for i in range(at, at + r["withdrawal_delay"] - 1):
        if r["steps"][i][2] != "original":
            break
        now = Task.read(stream["tasks"][i])
        paid = {j: observe(now.words[j]) for j in r["steps"][i][3]}
        require(
            all(rule.predict(now.words[j]) == v for j, v in paid.items())
            and "answer" in now.result(paid),
            "visible mismatch",
        )
        hidden = sum(observe(x) != rule.predict(x) for x in now.words)
        results = []
        for scale in (1, 12):
            queue = deepcopy(stream["tasks"][i + 1 : i + 25])
            for item in queue:
                item["budget"] *= scale
                for row in item["items"]:
                    row["cost"] *= scale
            jobs = [Task.read(t) for t in queue]
            planner = Audit(rule, now, jobs, tuple(range(12)), (1, 4))
            for mode in ("never", "value", "always"):
                readings = paid.copy()
                spend = 0
                while (q := planner.plan(readings, 6 - spend, mode))["status"] == "ask":
                    j = now.ids.index(q["item"])
                    require(j not in readings and spend + now.costs[j] <= 6, "illegal check")
                    spend += now.costs[j]
                    readings[j] = observe(now.words[j])
                total = spend
                for a, t, use in zip(queue, jobs, q["modes"], strict=True):
                    w = Inspection(t, rule, use)
                    while (position := w.next()) is not None:
                        w.add(observe(t.words[position]))
                    verify(a, w.result(), observe)
                    total += w.spent
                results.append(
                    {
                        "scale": scale,
                        "policy": mode,
                        "audit": spend,
                        "total": total,
                        "found": q["status"] == "withdrawn",
                    }
                )
        steps.append(
            {"job": i + 1, "paid": len(paid), "wrong_unread": hidden, "alternatives": results}
        )
    require(sum(t["wrong_unread"] for t in steps) == 22, "different old blind spot")
    return {"case": "A14", "rule": key, "results": steps}
