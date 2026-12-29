"""Independent minimax for all partial truth tables on three public switches."""

from __future__ import annotations

from collections import Counter
from functools import lru_cache
from itertools import combinations, product

from inquiry import inquire

from .oracle import Data, require

POINTS = [format(i, "03b") for i in range(8)]
NEIGHBORS = [(i, j) for i, j in combinations(range(8), 2) if (i ^ j).bit_count() == 1]


@lru_cache(maxsize=6561)
def depth(table: str) -> int:
    if any({table[i], table[j]} == {"0", "1"} for i, j in NEIGHBORS):
        return 0
    # No geometric guidance. Try every unseen placement and both labels.
    return 1 + min(
        max(depth(table[:i] + bit + table[i + 1 :]) for bit in "01")
        for i, value in enumerate(table)
        if value == "?"
    )


def verify_contrasts() -> Data:
    counts: Counter = Counter()
    for entries in product("01?", repeat=8):
        if "1" not in entries or "0" not in entries:
            continue
        table = "".join(entries)
        card = {
            "scope": "switch",
            "task": "review",
            "fields": list("abc"),
            "actions": ["x", "y"],
            "vary": list("abc"),
            "focus": [],
            "policy": {"": "x"},
            "budget": 2,
            "records": [
                {"id": f"r{i}", "x": POINTS[i], "ok": ["xy"[int(b)]]}
                for i, b in enumerate(table)
                if b != "?"
            ],
        }
        out = inquire(card)
        minimum = depth(table)
        require(out["minimum"] == minimum, "contrast cost")
        if not minimum:
            require(out["status"] == "localized", "unnecessary experiment")
            a, b = map(POINTS.index, out["contrast"]["pair"])
            require((a, b) in NEIGHBORS and {table[a], table[b]} == {"0", "1"}, "wrong pair")
        else:
            require(out["status"] == "ask", "missed experiment")
            q = out["question"]
            i = POINTS.index(q["input"])
            require(table[i] == "?", "repeat experiment")
            tails = []
            for bit in "01":
                nxt = table[:i] + bit + table[i + 1 :]
                branch = q["branches"][bit]
                a, b = map(POINTS.index, branch["pair"])
                require({nxt[a], nxt[b]} == {"0", "1"}, "bad contrast forecast")
                require(branch["remaining_cost"] == depth(nxt), "branch cost")
                tails.append(depth(nxt))
            require(1 + max(tails) == minimum, "suboptimal research direction")
        counts[str(minimum)] += 1
    require(sum(counts.values()) == 6050, "lost partial functions")
    return dict(sorted(counts.items()))
