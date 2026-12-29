"""Generate public cards independently of outcome polarity and private mechanism."""

from __future__ import annotations

from itertools import product
from random import Random
from typing import Any, Iterator

Data = dict[str, Any]
CRITERION = "inspection"
FAMILIES = ("odd", "absent", "single", "multiple", "third-0", "third-1", "third-2", "even-positive")
TARGETS = 24
PAIRS = 6


def law(course: Data, x: str) -> int:
    n = x.count(course["symbol"])
    results = (
        n % 2 == 1,
        n == 0,
        n == 1,
        n >= 2,
        n % 3 == 0,
        n % 3 == 1,
        n % 3 == 2,
        n > 0 and n % 2 == 0,
    )
    return int(results[FAMILIES.index(course["family"])]) ^ course["flip"]


def weighted(rng: Random, n: int, ones: int) -> str:
    indices = set(rng.sample(range(n), ones))
    return "".join("1" if i in indices else "0" for i in range(n))


def card(
    rng: Random, width: int, words: list[str], need: int | None = None, criterion: str = CRITERION
) -> Data:
    words = list(words)
    rng.shuffle(words)
    keys = rng.sample(range(1000, 10000), len(words))
    items = [
        {"id": f"p{k}", "x": x, "cost": rng.randrange(1, 5) if need else 1}
        for k, x in zip(keys, words)
    ]
    return {
        "scope": f"inspection-{rng.getrandbits(64):016x}",
        "criterion": criterion,
        "fields": [f"f{i}" for i in rng.sample(range(10**6), width)],
        "items": items,
        "budget": sum(r["cost"] for r in items),
        "goal": {"at_least": need} if need else "detail",
    }


def survey(rng: Random, width: int) -> Data:
    return card(rng, width, [weighted(rng, width, k) for k in range(width + 1)])


def cube(rng: Random, width: int) -> Data:
    return card(rng, width, ["".join(w) for w in product("01", repeat=width)])


def cohort(seed: int) -> Iterator[Data]:
    rng = Random(seed)
    for family in FAMILIES:
        for symbol in "01":
            course: Data = {"family": family, "symbol": symbol, "flip": rng.randrange(2)}
            course["sources"] = [survey(rng, n) for n in (2, 3, 4, 5)]
            tasks = []
            for i in range(TARGETS):
                width = rng.randrange(6, 13)
                count = rng.randrange(16, 25)
                words = [weighted(rng, width, rng.randrange(width + 1)) for _ in range(count)]
                need = (1, count, 2, count - 1, count // 2, 1)[i % 6]
                tasks.append(
                    {"card": card(rng, width, words, need), "distractor": rng.randrange(width)}
                )
            course["targets"] = tasks
            course["masked"] = cube(rng, 6)
            course["ignored"] = rng.randrange(6)
            course["drift"] = cube(rng, 6)
            course["return"] = [survey(rng, n) for n in (2, 3, 4, 5, 7)]
            yield course


def labels(c: Data, t: Data, variant: str = "same", skip: int = -1) -> list[int]:
    out = []
    for r in t["items"]:
        x = r["x"]
        if variant == "mask":
            assert 0 <= skip < len(x)
            x = x[:skip] + x[skip + 1 :]
        if variant == "order":
            out.append(int(x[0] != x[-1] and x[2] == "1"))
        elif variant in ("mask", "same", "inverted"):
            out.append(law(c, x) ^ int(variant == "inverted"))
        else:
            raise ValueError(variant)
    return out
