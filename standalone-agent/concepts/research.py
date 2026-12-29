"""Design a fresh, explicitly funded experiment from a gap in current evidence."""

from __future__ import annotations

from collections import Counter
from fractions import Fraction

from decision_agent.model import integer
from inquiry.records import check

from .learning import Track
from .machines import Data, programs


def design(width: int) -> list[str]:
    # Do not trust commutativity on the new system. For every mixed weight
    # include opposite orderings. Their observed results could differ.
    return list(
        dict.fromkeys(
            x
            for k in range(width + 1)
            for x in ("0" * (width - k) + "1" * k, "1" * k + "0" * (width - k))
        )
    )


def grant(widths: list[int], budget: int) -> None:
    integer(budget, "research budget")
    check(isinstance(widths, list) and len(widths) <= 32, "需要获准的实验列数列表")
    for w in widths:
        check(integer(w, "width", 1) <= 32, "实验列数超限")
    check(len(set(widths)) == len(widths), "实验列数重复")


def experiment(track: Track, criterion: str, scope: str, widths: list[int], budget: int) -> Data:
    grant(widths, budget)
    if track.unexplained:
        return {"status": "unknown", "reason": "outside_search", "evidence": track.describe()}
    if not track.sources:
        return {"status": "idle", "reason": "no_observations"}
    if track.tested:
        return {"status": "idle", "reason": "already_tested"}
    if track.paused:
        return {"status": "idle", "reason": "await_ordinary_support"}
    unused = set(widths) - {w for _, w in track.sources}
    if not unused:
        return {"status": "blocked", "reason": "no_new_width"}
    proposal = track.candidate
    options = []
    for n in sorted(unused):
        words = design(n)
        patterns = {i: tuple(programs()[i].run(x) for x in words) for i in track.possible}
        if proposal is not None:
            if len(set(patterns[proposal])) < 2:
                continue
            # An independent test is still required with only one model left.
            benefit = sum(p != patterns[proposal] for p in patterns.values())
        else:
            counts = Counter(patterns.values())
            size = len(patterns)
            benefit = (size * size - sum(v * v for v in counts.values())) // 2
            if not benefit and all(len(set(p)) == 1 for p in patterns.values()):
                continue
        cost = len(words)
        options.append((cost > budget, -Fraction(benefit, cost), cost, n, benefit, words, patterns))
    if not options:
        return {"status": "unknown", "reason": "no_informative_design"}
    outside, _, cost, n, benefit, words, patterns = min(options)
    if outside:
        cheapest = min(q[2] for q in options)
        return {"status": "over_budget", "minimum": cheapest, "short": cheapest - budget}
    t = {
        "scope": scope,
        "criterion": criterion,
        "fields": [f"x{i+1}" for i in range(n)],
        "items": [{"id": str(i + 1), "x": x, "cost": 1} for i, x in enumerate(words)],
        "goal": "detail",
        "budget": cost,
    }
    result: Data = {
        "status": "propose",
        "purpose": "validate" if proposal is not None else "separate",
        "cost": cost,
        "distinctions": benefit,
        "task": t,
    }
    if proposal is not None:
        result["predictions"] = list(patterns[proposal])
    if benefit:
        first = proposal if proposal is not None else next(iter(patterns))
        other = next(i for i, p in patterns.items() if p != patterns[first])
        j = next(j for j in range(cost) if patterns[first][j] != patterns[other][j])
        result["disagreement"] = {
            "input": words[j],
            "programs": [programs()[i].key for i in (first, other)],
            "predictions": [patterns[i][j] for i in (first, other)],
        }
    return result
