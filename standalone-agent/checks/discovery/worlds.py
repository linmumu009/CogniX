"""Public work manifests and private grading laws, never imported by the learner."""

from __future__ import annotations

from random import Random
from typing import Callable, Iterator

from discovery.record import Data

Law = Callable[[str], int]
RELATIONS = (
    "neighbors",
    "reflection",
    "gap",
    "triple",
    "direction",
    "conditional",
    "pulse",
    "both_pairs",
    "turn",
)
LOCAL = ("boundary", "selector")
WAVES = 3
PER_WAVE = 48
PRICE = 8


def environment(family: str, symbol: str, invert: int) -> Law:
    alt = "0" if symbol == "1" else "1"

    def outcome(x: str) -> int:
        if family == "neighbors":
            yes = symbol * 2 in x
        elif family == "reflection":
            yes = x == x[::-1]
        elif family == "gap":
            yes = any(c == d == symbol for c, d in zip(x, x[2:]))
        elif family == "triple":
            yes = symbol * 3 in x
        elif family == "direction":
            yes = symbol + alt in x
        elif family == "conditional":
            yes = (x[0] == symbol) != (symbol * 2 in x)
        elif family == "pulse":
            yes = symbol + alt + symbol in x
        elif family == "both_pairs":
            yes = "00" in x and "11" in x
        elif family == "turn":
            yes = symbol * 2 + alt in x
        elif family == "boundary":
            yes = x[0] != x[-1]
        elif family == "selector":
            yes = (x[0] if x[1] == symbol else x[-1]) == symbol
        else:
            raise ValueError("unknown hidden environment")
        return int(yes) ^ invert

    return outcome


def task(
    rng: Random,
    criterion: str,
    *,
    n: int,
    count: int = 16,
    factor: int = 1,
    k: int | None = None,
    context: int | None = None,
    unit: bool = False,
) -> Data:
    xs = []
    for _ in range(count):
        bits = rng.choices("01", k=n)
        if context is not None:
            bits[context] = "1"
        xs.append("".join(bits))
    need = k or rng.choice((1, count, 2, count - 1))
    prices = [factor if unit else factor * rng.randint(1, 4) for _ in xs]
    ids = rng.sample(range(1000, 9999), count)
    return {
        "scope": f"work-{rng.getrandbits(64):016x}",
        "criterion": criterion,
        "fields": [f"col-{v}" for v in rng.sample(range(100000), n)],
        "items": [{"id": str(i), "x": x, "cost": c} for i, x, c in zip(ids, xs, prices)],
        "budget": sum(prices),
        "goal": {"at_least": need},
    }


def project(
    rng: Random,
    criterion: str,
    *,
    funded: bool,
    calls: int = 2,
    count: int = PER_WAVE,
    factor: int = 1,
) -> Data:
    def job() -> Data:
        return task(rng, criterion, n=rng.randint(8, 13), factor=factor)

    p = job()
    return {
        "work": {
            "present": p,
            "queue": [job() for _ in range(count - 1)],
            "audit": [r["id"] for r in p["items"][:8]],
            "budget": 3,
        },
        "study": {
            "widths": [4, 5, 6, 7, 8, 9, 10] if funded else [],
            "calls": calls if funded else 0,
            "budget": 320 if funded else 0,
            "price": PRICE,
        },
    }


def courses(seed: int, side: int) -> Iterator[Data]:
    rng = Random(f"representations.{seed}")
    for i, family in enumerate(RELATIONS + LOCAL):
        criterion = f"measurement-{rng.getrandbits(48):012x}"
        yield {
            "family": family,
            "symbol": str((i + side) % 2),
            "invert": side if family in ("reflection", "both_pairs") else rng.randrange(2),
            "waves": [project(rng, criterion, funded=(j == 0)) for j in range(WAVES)],
        }
