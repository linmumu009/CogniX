"""Small independent game oracle. Deliberately slow and structurally different.

Start with one concrete record per world. For each budget try *every* move, group
its concrete successors by the public reading, then ask whether all groups win on
a smaller budget. No import from the agent, no graph search or value propagation.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Any

Data = dict[str, Any]
# One row per actual world. Every row in the same history has the same public facts.
World = tuple[str, tuple[str, ...]]
History = tuple[World, ...]


class Oracle:
    def __init__(self, problem: Data):
        self.problem = problem
        self.start = self.history(problem["cases"], problem.get("initial", []))
        # Instance-local caches. Clear after a sweep to avoid retaining older games.
        self.moves = lru_cache(None)(self._moves)
        self.winning = lru_cache(None)(self._winning)

    @staticmethod
    def history(cases: list[str], facts: list[str]) -> History:
        return tuple((c, tuple(sorted(facts))) for c in sorted(cases))

    def done(self, history: History) -> bool:
        for goal in self.problem["goals"]:
            if goal.get("identify") and len(history) != 1:
                return False
            if "answers" in goal and len({goal["answers"][w] for w, _ in history}) != 1:
                return False
            for _, held in history:
                if any(all(f in held for f in group) for group in goal.get("against", [])):
                    return False
                if "evidence" in goal and not any(
                    all(f in held for f in group) for group in goal["evidence"]
                ):
                    return False
        return True

    def _moves(self, history: History) -> dict[str, dict[str, History]]:
        moves = {}
        for action in self.problem["actions"]:
            if not all(x in self.problem["permissions"] for x in action["permissions"]):
                continue
            if not all(x in self.problem["trusted"] for x in action["sources"]):
                continue
            groups: dict[str, list[World]] = {}
            for world, held in history:
                if any(f not in held for f in action.get("requires", [])):
                    break
                if any(f in held for f in action.get("unless", [])):
                    break
                if any(
                    world in group and f not in held
                    for f, group in action.get("needs_if", {}).items()
                ):
                    break
                for result in action["outcomes"]:
                    if "cases" in result and world not in result["cases"]:
                        continue
                    after = list(held)
                    for f in result.get("remove", []):
                        if f in after:
                            after.remove(f)
                    for f in result.get("add", []):
                        if f not in after:
                            after.append(f)
                    groups.setdefault(result["label"], []).append((world, tuple(sorted(after))))
            else:  # Every world admitted the same action.
                moves[action["id"]] = {label: tuple(rows) for label, rows in groups.items()}
        return moves

    def first(self, history: History, available: int) -> list[str]:
        if self.done(history):
            return []
        possible = []
        options = self.moves(history)
        for move in self.problem["actions"]:
            key = move["id"]
            after = available - move["cost"]
            if after < 0 or key not in options:
                continue
            if all(self.winning(group, after) for group in options[key].values()):
                possible.append(key)
        return possible

    def _winning(self, history: History, available: int) -> bool:
        if self.done(history):
            return True
        if available == 0:
            return False
        return bool(self.first(history, available))
