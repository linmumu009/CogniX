"""Frozen synthetic exporters. Private rules and grading tables never enter a question.

The reference implementation counts preceding rows by pairwise comparison.
It does not use the proposer's interpreter, a sort, or its edit checker.
"""

from __future__ import annotations

import random
from dataclasses import dataclass
from itertools import permutations, product
from typing import Iterator

from copy_agent.files import Data, Tree, identity, stamp

Rows = list[list[int]]
Keys = tuple[tuple[int, ...], tuple[int, ...]]


def observed(keys: Keys, rows: Rows) -> list[int]:
    groups, order = keys

    def precedes(i: int, j: int) -> bool:
        for k in groups:
            if rows[i][k - 1] != rows[j][k - 1]:
                return False
        for k in order:
            a, b = rows[i][abs(k) - 1], rows[j][abs(k) - 1]
            if a != b:
                return a < b if k > 0 else a > b
        return i < j

    return [1 + sum(precedes(j, i) for j in range(len(rows))) for i in range(len(rows))]


def tables(width: int) -> Iterator[Rows]:
    """Exhaust all ordered pairs of binary rows, including ties."""
    bits = list(product(range(2), repeat=width))
    for left in bits:
        for right in bits:
            yield [list(left), list(right)]


def pages(batches: list[Rows], numbers: list[list[int]]) -> Tree:
    """Fixed format. Identities, input rows, order and links are outside the edit language."""
    output = {}
    top = ["# 编号索引"]
    for i, (batch, labels) in enumerate(zip(batches, numbers, strict=True), 1):
        head = f"册{i}"
        top.append(f"[{head}]({head}/清单.md)")
        lines = [f"# {head}", "[目录](../索引.md)"]
        for n, (row, label) in enumerate(zip(batch, labels, strict=True), 1):
            item = f"{head}-{n:02d}"
            cols = " ".join(map(str, row))
            lines.append(f"{item} | {cols} | [编号{label}](附注/{n:02d}.md)")
            output[
                f"{head}/附注/{n:02d}.md"
            ] = f"# 编号{label}\n\n记录 {item}\n\n[来源](../清单.md)\n".encode()
        output[f"{head}/清单.md"] = ("\n\n".join(lines) + "\n").encode()
    output["索引.md"] = ("\n\n".join(top) + "\n").encode()
    # Reopened trees are ordered by relative path. Preserve link order within each page.
    return dict(sorted(output.items()))


@dataclass(frozen=True)
class World:
    before: Keys
    target: Keys
    batches: list[Rows]

    def measure(self, probe: Rows) -> list[int]:
        return observed(self.before, probe)

    def grade(self, rows: Rows) -> list[int]:
        return observed(self.target, rows)

    def original(self) -> Tree:
        return pages(self.batches, [self.measure(rows) for rows in self.batches])

    def expected(self) -> Tree:
        return pages(self.batches, [self.grade(rows) for rows in self.batches])

    def seal(self) -> str:
        return stamp(
            [self.before, self.target, identity(self.original()), identity(self.expected())]
        )


@dataclass(frozen=True)
class Pair:
    card: Data
    arms: tuple[World, World]

    def seal(self) -> str:
        return stamp([self.card, *[world.seal() for world in self.arms]])


def pair(seed: int, kind: int) -> Pair:
    """Choose the two mechanisms before observing any proposal. The same public
    table must admit both mechanisms, but their repaired outputs must differ.
    """
    rng = random.Random(f"export/v1/{seed}/{kind}")
    width, groups, orders = {1: (3, 1, 1), 2: (4, 1, 0), 3: (4, 0, 2), 4: (5, 0, 1)}[kind]
    x, y, z = rng.sample(range(1, width + 1), 3)
    edit = [kind, z if kind in (2, 4) else 0]

    def make(axis: int) -> tuple[Keys, Keys]:
        if kind == 1:
            return (((z,), (axis,)), ((), (axis,)))
        if kind == 2:
            return (((axis,), ()), ((axis,), (z,)))
        if kind == 3:
            return (((), (z, axis)), ((), (z, -axis)))
        return (((), (axis,)), ((z,), (axis,)))

    candidates = [
        (keys[:groups], keys[groups:])
        for keys in permutations(range(1, width + 1), groups + orders)
    ]
    rules = [make(axis) for axis in (x, y)]
    for _ in range(1000):
        rows = [[rng.randrange(4) for _ in range(width)] for _ in range(rng.randint(6, 9))]
        for row in rows:
            row[y - 1] = row[x - 1]
        seen = observed(rules[0][0], rows)
        if sum(observed(keys, rows) == seen for keys in candidates) != 2:
            continue
        if observed(rules[0][1], rows) == seen:
            continue
        break
    else:
        raise ValueError("cannot construct ambiguous export")
    card = {"shape": [groups, orders], "rows": rows, "seen": seen, "edit": edit}
    for _ in range(100):
        batches = [rows]
        for length in (6, 8):
            data = [[rng.randrange(6) for _ in range(width)] for _ in range(length)]
            data.append(data[0].copy())
            batches.append(data)
        a, b = (World(before, target, batches) for before, target in rules)
        if a.expected() != b.expected():
            return Pair(card, (a, b))
    raise ValueError("new tables did not separate repairs")
