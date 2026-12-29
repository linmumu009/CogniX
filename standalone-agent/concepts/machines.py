"""Induce executable, order-invariant finite-state programs over binary columns."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from functools import lru_cache
from itertools import product
from typing import Any, Iterable

from inquiry.records import bits

Data = dict[str, Any]


@dataclass(frozen=True)
class Machine:
    """Initial state 0. Each row says where to go on input 0 and input 1."""

    step: tuple[tuple[int, int], ...]
    output: tuple[int, ...]

    def run(self, word: str) -> int:
        bits(word, len(word))
        state = 0
        for c in word:
            state = self.step[state][int(c)]
        return self.output[state]

    @property
    def key(self) -> str:
        return "/".join(f"{a}{b}" for a, b in self.step) + "-" + "".join(map(str, self.output))

    def describe(self) -> Data:
        return {
            "id": self.key,
            "start": 0,
            "next": [list(row) for row in self.step],
            "output": list(self.output),
        }


def canonical(rows: tuple[tuple[int, int], ...]) -> bool:
    # First visit order removes state renamings and unreachable states.
    known = [0]
    for s in known:
        for dest in rows[s]:
            if dest not in known:
                known.append(dest)
    if known != list(range(len(rows))):
        return False
    # Adjacent swaps generate all permutations. This is an inductive bias,
    # never an assumption used to certify an inspection result.
    return all(rows[a][1] == rows[b][0] for a, b in rows)


def minimal(m: Machine) -> bool:
    groups = m.output
    for _ in m.step:
        sigs = [(g, groups[a], groups[b]) for g, (a, b) in zip(groups, m.step)]
        refined = tuple(sigs.index(sig) for sig in sigs)
        if len(set(refined)) == len(groups):
            return True
        if refined == groups:
            return False
        groups = refined
    return False


@lru_cache(maxsize=1)
def programs() -> tuple[Machine, ...]:
    """Search transition graphs and output assignments, with no predicate list."""
    result = []
    for n in range(1, 4):
        edges = [(i, j) for i in range(n) for j in range(n)]
        for rows in product(edges, repeat=n):
            if canonical(rows):
                for values in product((0, 1), repeat=n):
                    m = Machine(rows, values)
                    if minimal(m):
                        result.append(m)
    return tuple(result)


@lru_cache(maxsize=1024)
def predictions(word: str) -> tuple[int, ...]:
    return tuple(m.run(word) for m in programs())


def compatible(samples: Iterable[tuple[str, int]]) -> tuple[int, ...]:
    live = tuple(range(len(programs())))
    for x, value in samples:
        values = predictions(x)
        live = tuple(i for i in live if values[i] == value)
        if not live:
            break
    return live


def smallest(live: Iterable[int]) -> tuple[int, ...]:
    live = tuple(live)
    n = min((len(programs()[i].step) for i in live), default=0)
    return tuple(i for i in live if len(programs()[i].step) == n)


def question(ids: tuple[int, ...]) -> Data | None:
    """Shortest nonempty word distinguishing some pair of tied programs."""
    if len(ids) < 2:
        return None
    a = programs()[ids[0]]
    best: Data | None = None
    for i in ids[1:]:
        b = programs()[i]
        todo = deque([(0, 0, "")])
        visited = {(0, 0)}
        while todo:
            s, t, word = todo.popleft()
            if best is not None and len(word) >= len(best["input"]):
                continue
            for bit in (0, 1):
                x, y = a.step[s][bit], b.step[t][bit]
                w = word + str(bit)
                if a.output[x] != b.output[y]:
                    best = {
                        "input": w,
                        "programs": [a.key, b.key],
                        "predictions": [a.output[x], b.output[y]],
                    }
                    break
                if (x, y) not in visited:
                    visited.add((x, y))
                    todo.append((x, y, w))
    return best


@lru_cache(maxsize=160)
def projections(words: tuple[str, ...]) -> tuple[tuple[int, ...], ...]:
    """Prediction bit masks. Slot 0 uses all columns, slot j omits column j (1-based)."""
    width = len(words[0])
    views = [words]
    if width > 1:
        views.extend(tuple(x[:i] + x[i + 1 :] for x in words) for i in range(width))
    table = [[0] * len(views) for _ in programs()]
    for j, view in enumerate(views):
        for pos, word in enumerate(view):
            # All reachable programs commute. Cache only one ordering of each word.
            ordered = "".join(sorted(word))
            for i, value in enumerate(predictions(ordered)):
                if value:
                    table[i][j] |= 1 << pos
    return tuple(tuple(row) for row in table)
