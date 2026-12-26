"""Finite test families. Generate task descriptions only, never a recommended move."""

from __future__ import annotations

from collections.abc import Iterator
from itertools import product
from random import Random
from typing import Any

Data = dict[str, Any]


def _move(key: str, cost: int, outcomes: list[Data], **rest: Any) -> Data:
    return {
        "id": key,
        "kind": "observe",
        "cost": cost,
        "permissions": ["p"],
        "sources": ["s"],
        "outcomes": outcomes,
        **rest,
    }


def _base(cases: list[str], budget: int, moves: list[Data]) -> Data:
    return {
        "scope": "generated@1",
        "budget": budget,
        "cases": cases,
        "initial": ["open"],
        "permissions": ["p"],
        "trusted": ["s"],
        "goals": [{"id": "which", "identify": True}, {"id": "result", "evidence": [["ready"]]}],
        "actions": moves,
    }


def binary_games() -> Iterator[Data]:
    """Every two ordered binary sensors on 3 cases × every extra-work subset.

    1 means the left label, 2 the right one, 3 means both are possible even if
    repeatedly taking the same reading. This includes useless or duplicate sensors.
    """
    cases = ["w", "x", "y"]
    for codes in product((1, 2, 3), repeat=6):
        sensors = []
        for j in range(2):
            outcomes: list[Data] = []
            for bit, label in [(1, "low"), (2, "high")]:
                group = [case for k, case in enumerate(cases) if codes[3 * j + k] & bit]
                if group:
                    outcomes.append({"label": label, "cases": group})
            sensors.append(_move(f"m{j}", 1, outcomes, requires=["open"]))
        for extra in range(8):
            requires = [case for i, case in enumerate(cases) if extra & (1 << i)]
            moves = sensors + [
                _move(
                    "supply",
                    1,
                    [{"label": "supplied", "add": ["supply"]}],
                    kind="change",
                    unless=["supply"],
                ),
                _move(
                    "make",
                    1,
                    [{"label": "made", "add": ["made"], "remove": ["open"]}],
                    kind="change",
                    requires=["open"],
                    needs_if={"supply": requires} if requires else {},
                ),
                _move("verify", 1, [{"label": "verified", "add": ["ready"]}], requires=["made"]),
            ]
            yield _base(cases, 4, moves)


def ordered_game(costs: tuple[int, ...]) -> Data:
    """Ordered boundaries, with the remaining work compressed into terminal steps."""
    cases = [f"w{i}" for i in range(len(costs))]
    moves = [
        _move(
            f"q{i}",
            1,
            [{"label": "l", "cases": cases[:i]}, {"label": "r", "cases": cases[i:]}],
            requires=["open"],
        )
        for i in range(1, len(cases))
    ]
    for i, cost in enumerate(costs):
        others = cases[:i] + cases[i + 1 :]
        # A world-dependent operation needs a certificate never provided in the
        # other worlds. It can only be used when all those worlds are ruled out.
        moves.append(
            _move(
                f"end{i}",
                cost,
                [{"label": "ok", "add": ["ready"], "remove": ["open"]}],
                kind="change",
                needs_if={"not_applicable": others} if others else {},
            )
        )
    return _base(cases, 6, moves)


def ordered_costs() -> Iterator[tuple[int, ...]]:
    for length in range(2, 7):
        yield from product((1, 2, 3), repeat=length)
    yield (5, 2, 2, 2, 2, 2, 2, 2, 2)


def ordered_first(costs: tuple[int, ...], budget: int) -> list[str]:
    """Separate exact check via aligned dyadic intervals, not a game solver."""

    def fits(weights: tuple[int, ...]) -> bool:
        cursor = 0
        for w in weights:
            size = 1 << w
            cursor += (-cursor) % size + size
        return cursor <= 1 << (budget - 1)

    return [
        f"q{i}" for i in range(1, len(costs)) if budget > 0 and fits(costs[:i]) and fits(costs[i:])
    ]


def mixed_games(seed: int, size: int) -> Iterator[Data]:
    """Unordered, weighted, partially overlapping readings and stateful operations.

    The input distribution is deliberately varied. Its solvable fraction is not a
    measure of agent quality. This generator is independent of the tested planner.
    """
    rng = Random(seed)

    def pick(source: list[str], probability: float) -> list[str]:
        return [s for s in source if rng.random() < probability]

    for turn in range(size):
        worlds = [f"w{turn}_{j}" for j in range(rng.randint(1, 5))]
        rng.shuffle(worlds)
        tokens = [f"f{i}" for i in range(rng.randint(2, 5))]
        moves = []
        for j in range(rng.randint(2, 8)):
            labels = [f"l{k}" for k in range(rng.randint(1, 3))]
            mapped: dict[str, list[str]] = {label: [] for label in labels}
            for w in worlds:
                for lab in pick(labels, 0.45) or [rng.choice(labels)]:
                    mapped[lab].append(w)
            outcomes = []
            for lab, group in mapped.items():
                if not group:
                    continue
                added = pick(tokens, 0.24)
                dropped = [t for t in pick(tokens, 0.2) if t not in added]
                outcomes.append({"label": lab, "cases": group, "add": added, "remove": dropped})
            need = pick(tokens, 0.1)
            condition = pick(worlds, 0.5)
            moves.append(
                _move(
                    f"op{turn}_{j}",
                    rng.randint(1, 3),
                    outcomes,
                    kind=(
                        "change"
                        if any(o["remove"] for o in outcomes)
                        else rng.choice(["observe", "change"])
                    ),
                    requires=need,
                    unless=[t for t in pick(tokens, 0.08) if t not in need],
                    needs_if={rng.choice(tokens): condition}
                    if condition and rng.random() < 0.24
                    else {},
                    permissions=["denied"] if rng.random() < 0.09 else pick(["read", "edit"], 0.5),
                    sources=["unverified"] if rng.random() < 0.09 else ["s"],
                    **({"wait": rng.randrange(5)} if rng.random() < 0.7 else {}),
                )
            )
        rng.shuffle(moves)
        result = _base(worlds, rng.randint(0, 8), moves)
        result["initial"] = pick(tokens, 0.23)
        result["permissions"] = ["read", "edit"]
        result["scope"] = f"mixed@{turn}"
        goals: list[Data] = [
            {
                "id": "g",
                "evidence": [
                    pick(tokens, 0.36) or [rng.choice(tokens)] for _ in range(rng.randint(1, 2))
                ],
            }
        ]
        if rng.random() < 0.55:
            if rng.random() < 0.5:
                goals.append({"id": "kind", "identify": True})
            else:
                goals.append({"id": "kind", "answers": {w: str(rng.randrange(2)) for w in worlds}})
        if rng.random() < 0.2:
            goals.append({"id": "also", "evidence": [[rng.choice(tokens)]]})
        if rng.random() < 0.22:
            goals[0]["against"] = [pick(tokens, 0.27) or [rng.choice(tokens)]]
        result["goals"] = goals
        yield result
