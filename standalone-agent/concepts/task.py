"""An inspection verdict depends only on paid readings in this task."""

from __future__ import annotations

from dataclasses import dataclass

from decision_agent.model import fields, integer, name, names
from inquiry.records import bits, check, columns

from .machines import Data


@dataclass(frozen=True)
class Task:
    scope: str
    criterion: str
    columns: tuple[str, ...]
    ids: tuple[str, ...]
    words: tuple[str, ...]
    costs: tuple[int, ...]
    blocked: frozenset[str]
    budget: int
    threshold: int | None

    @classmethod
    def read(cls, raw: Data) -> Task:
        fields(raw, "task", "scope criterion fields items budget", "goal blocked")
        cols = columns(raw["fields"], 32)
        rows = raw["items"]
        check(isinstance(rows, list) and 1 <= len(rows) <= 128, "需要 1 至 128 个待核对项目")
        ids, words, costs = [], [], []
        for row in rows:
            fields(row, "item", "id x", "cost")
            ids.append(name(row["id"], "id"))
            words.append(bits(row["x"], len(cols)))
            costs.append(integer(row.get("cost", 1), "cost", 1))
        check(len(set(ids)) == len(ids), "项目编号重复")
        goal = raw.get("goal", "detail")
        threshold = None
        if goal != "detail":
            fields(goal, "goal", "at_least")
            threshold = integer(goal["at_least"], "at_least", 1)
            check(threshold <= len(rows), "门槛超过项目数")
        denied = names(raw.get("blocked", []), "blocked")
        check(denied <= set(ids), "不能限制不存在的项目")
        return cls(
            name(raw["scope"], "scope"),
            name(raw["criterion"], "criterion"),
            cols,
            tuple(ids),
            tuple(words),
            tuple(costs),
            denied,
            integer(raw["budget"], "budget"),
            threshold,
        )

    def result(self, readings: dict[int, int]) -> Data:
        """No learner, hint, column or historical observation participates here."""
        ones = [self.ids[i] for i, v in readings.items() if v]
        zeros = [self.ids[i] for i, v in readings.items() if not v]
        high = len(self.ids) - len(zeros)
        info: Data = {"bounds": [len(ones), high]}
        if self.threshold is None:
            if len(readings) == len(self.ids):
                return {
                    **info,
                    "answer": {key: readings[i] for i, key in enumerate(self.ids)},
                    "evidence": list(self.ids),
                }
        elif len(ones) >= self.threshold:
            return {**info, "answer": True, "evidence": ones[: self.threshold]}
        elif high < self.threshold:
            return {
                **info,
                "answer": False,
                "evidence": zeros[: len(self.ids) - self.threshold + 1],
            }
        return info

    def reserve(self, readings: dict[int, int]) -> int:
        # With independent unknown results an adversary can keep the threshold
        # unresolved until the final item. The full unread bill is tight.
        return sum(c for i, c in enumerate(self.costs) if i not in readings)
