"""Revisit every previous three-position failure, using only prior paid measurements."""

from __future__ import annotations

from collections import Counter
from itertools import combinations, product
from typing import Iterator

from discovery.learning import Laboratory
from discovery.record import Data, digest
from ..inquiry_chain import handoff, play, screen_task
from ..concepts.oracle import require


def problems() -> Iterator[tuple[tuple[int, ...], str, int]]:
    quiet = play(screen_task(), lambda _: 0)
    words = [e["before"]["question"]["input"] for e in quiet["history"][:10]]
    for ids in combinations(range(10), 3):
        known = {"".join(x[i] for i in ids) for x in words}
        for pat in map("".join, product("01", repeat=3)):
            if pat not in known:
                for usual in (0, 1):
                    yield ids, pat, usual


def trial(indices: tuple[int, ...], pattern: str, default: int) -> Data:
    def truth(x: str) -> int:
        return default ^ int("".join(x[j] for j in indices) == pattern)

    paid: dict[str, int] = {}

    def measure(x: str) -> int:
        require(x not in paid, "repeated payment")
        paid[x] = truth(x)
        return paid[x]

    old = play(screen_task(), measure)
    review = handoff(old, 4)
    require(review is not None, "missing previous review")
    assert review
    prior = play(review, measure)
    require(prior["status"] == "localized", "no eligible contrast")
    rows = [[x, y] for x, y in paid.items()]
    context = {
        "scope": "positional",
        "criterion": "value",
        "observations": rows,
        "widths": [10, 11, 12],
        "budget": 120,
        "opportunity": 250,
        "price": 8,
        "calls": 0,
    }
    s = Laboratory(context)
    while (step := s.decide())["status"] == "observe":
        if step["purpose"] == "validate":
            require({len(x) for x in step["inputs"]}.isdisjoint(map(len, paid)), "old validation")
        s.receive({"ticket": step["ticket"], "values": [measure(x) for x in step["inputs"]]})
    report = s.result()
    require(report["spent"] == len(paid) - len(rows) and not report["calls"], "lost local charge")
    require(report["old_collision"] is not None, "missing prior collision")
    require(Laboratory(context, receipts=report["receipts"]).result() == report, "lost induction")
    exact = False
    if s.rule:
        e = s.rule
        # Check every complete word, not just a sample of supported configurations.
        exact = all(
            e.predict(x) == truth(x)
            for n in (10, 11, 12)
            for x in map("".join, product("01", repeat=n))
        )
    return {
        "seen": len(rows),
        "state": step["status"],
        "cost": step["spent"],
        "exact": exact,
        "tip": report["tip"],
        "rule": step.get("rule"),
        "phases": [[e["action"]["purpose"], e["action"]["cost"]] for e in report["history"]],
    }


def run() -> Data:
    rows = [trial(*p) for p in problems()]
    return {
        "cases": len(rows),
        "prior": sum(r["seen"] for r in rows),
        "exact": sum(r["exact"] for r in rows),
        "states": dict(Counter(r["state"] for r in rows)),
        "spent": sum(r["cost"] for r in rows),
        "digest": digest(rows),
    }
