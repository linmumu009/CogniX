"""Vary the position and polarity of a hidden trigger, keeping public tasks identical."""

from __future__ import annotations

from itertools import combinations, product
from math import comb

from inquiry import inquire

from .oracle import Data, require


def blind_spots() -> Data:
    # Count trigger locations, not independent experiments. Each row is a
    # possible question, never a hint about the positions that matter.
    width = 10
    initial, total = 10, 22
    task = {
        "scope": "constant?",
        "task": "screen",
        "premise": "open",
        "size": width,
        "budget": total,
        "seen": {},
    }
    base = inquire(task, [0] * total)
    require(base["status"] == "unknown" and "answer" not in base, "assumed low order")
    queries = [entry["before"]["question"] for entry in base["history"]]
    rows = [q["input"] for q in queries]
    require(len(set(rows)) == total and base["spent"] == total, "wasted read")
    require(all(q["stage"] == "coverage" for q in queries[:initial]), "wrong premise test")
    extra = total - initial
    unseen = [
        format(i, "010b") for i in range(1 << width) if format(i, "010b") not in rows[:initial]
    ]
    naive = unseen[:extra]
    scanned = hidden = naive_found = latest = 0
    for cols in combinations(range(width), 3):

        def pattern(row: str) -> str:
            return "".join(row[i] for i in cols)

        projections = [pattern(row) for row in rows]
        for values in product("01", repeat=3):
            trigger = "".join(values)
            scanned += 1
            if trigger in projections[:initial]:
                continue
            hidden += 1
            naive_found += int(any(pattern(x) == trigger for x in naive))
            require(trigger in projections, "a triple stayed invisible")
            pos = projections.index(trigger)
            latest = max(latest, pos + 1)
            for usual in (0, 1):
                observations = [usual ^ int(v == trigger) for v in projections[: pos + 1]]
                end = inquire(task, observations)
                require(
                    end["spent"] == pos + 1 and end["status"] == "conflict", "missed withdrawal"
                )
                require("answer" not in end, "delivered refuted claim")
                for k, entry in enumerate(end["history"]):
                    q = entry["before"]["question"]
                    require(q["input"] == rows[k], "trigger hint leaked into choice")
                    if k >= initial:
                        require(
                            q["prediction"] == usual and q["stage"] == "challenge", "no challenge"
                        )
                        require(q["branches"][str(1 - usual)] == "withdraw", "unfalsifiable")
    require(scanned == comb(width, 3) * 8 and 0 < hidden < scanned, "bad trigger census")

    # Two stable worlds that still have identical complete transcripts.
    other = [int(row[:4] == "0010") for row in rows]
    require(not any(other) and inquire(task, other) == base, "bad four-way control")
    require(base["research"]["aim"] == "unseen_input", "no next direction")
    return {
        "triggers": scanned,
        "hidden_after_initial": hidden,
        "withdrawals": 2 * hidden,
        "latest_read": latest,
        "lexicographic_found": naive_found,
        "additional_budget": extra,
        "uniform_miss_numerator": comb(len(unseen) - (1 << (width - 3)), extra),
        "uniform_miss_denominator": comb(len(unseen), extra),
        "four_way": {"prefix": "0010", "status": base["status"], "reads": base["spent"]},
    }
