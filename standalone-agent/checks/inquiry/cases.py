"""Generate the public materials separately from the private response functions."""

from __future__ import annotations

from itertools import product
from random import Random
from typing import Any, Iterator

Data = dict[str, Any]


def histories() -> Iterator[Data]:
    views: tuple[tuple[list[str], list[str]], ...] = (
        (["00", "01", "10", "11"], []),
        (["00", "01", "10", "11"], ["a"]),
        (["00", "00", "01", "11"], ["a"]),
    )
    for labels in product(("", "X", "Y", "XY"), repeat=4):
        for raw, focus in views:
            for initial in "XY":
                yield {
                    "task": "review",
                    "scope": "history",
                    "actions": list("XY"),
                    "fields": ["a", "b"],
                    "focus": focus,
                    "policy": {x[: len(focus)]: initial for x in raw},
                    "records": [
                        {"id": f"item{i}", "x": x, "ok": list(ok)}
                        for i, (x, ok) in enumerate(zip(raw, labels))
                    ],
                }


def handoffs() -> Iterator[Data]:
    for labels in product(("X", "Y", "Z", "XY", "YZ", "XZ", "XYZ"), repeat=4):
        yield {
            "task": "retain",
            "scope": "handoff",
            "actions": list("XYZ"),
            "fields": ["a", "b"],
            "lost": 2,
            "records": [
                {"id": f"item{i}", "x": format(i, "02b"), "ok": list(t)}
                for i, t in enumerate(labels)
            ],
        }


def erasures(seed: int) -> Iterator[Data]:
    rng = Random(seed)
    for width in range(2, 7):
        actions = [f"a{x}" for x in range(2**width)]
        rng.shuffle(actions)
        rows = [
            {"id": f"row{t}", "x": format(t, f"0{width}b"), "ok": [v]}
            for t, v in enumerate(actions)
        ]
        rng.shuffle(rows)
        for lost in (1, 2):
            yield {
                "task": "retain",
                "scope": "erasure",
                "actions": sorted(actions),
                "fields": list("abcdef"[:width]),
                "lost": lost,
                "records": rows,
            }


def probes(seed: int) -> Iterator[tuple[str, Data, list[dict[str, int]]]]:
    rng = Random(seed)
    for k in range(32):
        width = 3 + k % 3
        rows = [format(x, f"0{width}b") for x in range(1 << width)]
        a, b, c = rng.sample(range(width), 3)
        small = {x: int(x[b] < x[c]) for x in rows}
        large = {x: int(x[b] < min(x[a], x[c])) for x in rows}
        shown = {x: small[x] for x in rows if x[a] + x[b] + x[c] not in {"001", "110"}}
        task = {
            "task": "probe",
            "scope": f"sample-{rng.randrange(10**9)}",
            "fields": rng.sample(list("abcdefghijk"), width),
            "premise": "comparisons+and",
            "budget": 3,
            "seen": shown,
            "prices": {x: rng.randint(1, 3) for x in rows if x not in shown},
        }
        yield "paired", task, [small, large]

        # Natural comparisons. Ensure a positive example so large unconstrained
        # spaces do not dominate. Never condition selection on a solver's output.
        width = 3 + k % 2
        rows = [format(x, f"0{width}b") for x in range(1 << width)]
        indices = list(range(width))
        while True:
            tests = [(rng.sample(indices, 2), rng.randrange(2)) for _ in range(rng.randint(1, 2))]
            hidden = {
                x: int(all((x[l] < x[r] if op else x[l] == x[r]) for (l, r), op in tests))
                for x in rows
            }
            if any(hidden.values()):
                break
        y = rng.choice([x for x in rows if hidden[x]])
        seen = {x: hidden[x] for x in [y] + rng.sample(rows, rng.randrange(4))}
        card = {
            "task": "probe",
            "scope": f"sample-{rng.randrange(10**9)}",
            "fields": rng.sample(list("qrstuvwxyz"), width),
            "seen": seen,
            "premise": "comparisons+and",
            "prices": {x: rng.randint(1, 4) for x in rows},
            "budget": 64,
        }
        yield "identify", card, [hidden]
        yield "restrictions", {
            **card,
            "blocked": rng.sample(rows, len(rows) // 2),
            "budget": rng.randint(1, 9),
        }, [hidden]
        yield "target", {**card, "targets": rng.sample(rows, rng.randint(1, 3))}, [hidden]


def switches(seed: int, n: int = 10_000) -> Iterator[tuple[Data, int, int, str]]:
    rng = Random(seed)
    for code in range(16):
        i, j = rng.sample(range(n), 2)
        card = {
            "task": "screen",
            "scope": f"plant-{rng.randrange(10**9)}",
            "size": n,
            "premise": "at-most-two",
            "budget": 44,
            "seen": {},
        }
        yield card, i, j, format(code, "04b")
