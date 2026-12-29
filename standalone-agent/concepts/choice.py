"""Use a program to order tests, never to replace them."""

from __future__ import annotations

from fractions import Fraction

from .learning import Track, bindings, consistent, observation_mask
from .machines import Data, projections
from .task import Task


def choose(task: Task, track: Track, readings: dict[int, int]) -> tuple[int, Data]:
    pending = [i for i in range(len(task.ids)) if i not in readings]
    if task.threshold is None:
        # Every check is due. Keep the order fixed for an unbiased audit.
        return pending[0], {"method": "detail"}
    matrix = projections(task.words)
    active = track.active
    worlds: set[int] = set()
    method = "local"
    if active is not None:
        live = bindings(task, track, readings)
        if live:
            views = matrix[active]
            worlds = {views[0]} if live[0] == 0 else {views[j] for j in live}
            method = "reuse" if live[0] == 0 else "adapt"
            if len({sum((m >> i) & 1 for m in worlds) for i in pending}) < 2:
                worlds = set()
    if not worlds:
        observed = observation_mask(readings)
        worlds = {m for row in matrix for m in row if consistent(m, observed)}
        method = "local" if worlds else "unmodeled"
    ones = sum(readings.values())
    yes = task.threshold - ones
    no = len(pending) - yes + 1
    # Equal weight per distinct prediction vector, not per syntactic program.
    # Score fractional progress toward either certificate per unit of cost.
    total = len(worlds) or 2
    votes = {i: sum((m >> i) & 1 for m in worlds) if worlds else 1 for i in pending}

    def key(i: int) -> tuple:
        v = votes[i]
        score = Fraction(v * no + (total - v) * yes, task.costs[i])
        return (-score, abs(2 * v - total), task.costs[i], i)

    i = min(pending, key=key)
    return i, {"method": method, "votes": [total - votes[i], votes[i]], "needed": [no, yes]}
