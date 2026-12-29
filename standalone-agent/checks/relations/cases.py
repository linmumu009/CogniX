"""The examiner sees the generating functions. The agent sees only paid rows."""

from __future__ import annotations

from random import Random
from typing import Iterator

from discovery.record import Data
from ..discovery.worlds import Law, WAVES, project

KINDS = (
    "ordered_edges",
    "lex_edges",
    "mixed",
    "ordered_scan",
    "selector_scan",
    "guarded_vote",
    "turn",
    "two_prefixes",
    "exception",
)


def truth(kind: str, side: int) -> Law:
    def local(w: str) -> bool:
        if kind == "ordered_scan":
            return w == "".join(sorted(w))
        if kind == "selector_scan":
            return w[2 if w[0] == w[1] else 3] == "1"
        if kind == "guarded_vote":
            return w[0] == "1" and w[1:].count("1") >= 2
        if kind == "turn":
            return w[0] == "1" and w[1] != w[2] == w[3]
        if kind == "two_prefixes":
            return w[0] == "1" and (w[1:3] == "00" or w[1:] == "111")
        if kind == "exception":
            return w[0] == "1" or w[1:].count("1") == 1
        raise ValueError("no such relation")

    def f(word: str) -> int:
        x = word if not side else word[::-1].translate(str.maketrans("01", "10"))
        if kind == "ordered_edges":
            edge = x[:2] + x[-2:]
            flag = edge == "".join(sorted(edge))
        elif kind == "lex_edges":
            flag = x[:2] < x[-2:]
        elif kind == "mixed":
            flag = (x[1] == x[-2]) != ("1001" in x)
        else:
            votes = (local(x[i : i + 4]) for i in range(len(x) - 3))
            if kind in ("ordered_scan", "exception") or side and kind == "turn":
                flag = bool(sum(votes) % 2)
            else:
                flag = any(votes)
        return int(flag) ^ side

    return f


def courses(seed: int, side: int) -> Iterator[Data]:
    rng = Random(f"short-questions.{seed}")
    for family in KINDS:
        name = f"test-{rng.getrandbits(48):012x}"
        yield {
            "family": family,
            "side": side,
            "waves": [project(rng, name, funded=(j == 0), calls=2) for j in range(WAVES)],
        }
