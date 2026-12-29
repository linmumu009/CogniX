"""Combine two prior lessons with all hints removed on the third, new criterion."""

from __future__ import annotations

from random import Random
from typing import Any

from discovery.agent import Agent
from discovery.record import Data, digest
from ..concepts.oracle import require
from .oracle import checked
from .performance import outside
from .worlds import courses, environment, project

PAIRS = ((0, 1), (2, 4), (3, 5))


class CachedFeatures:
    """Offline counterfactual training, reoffering components only on identical observations."""

    def __init__(self, entries: list[Data]):
        self.lookup = {e["rows"]: e["result"].get("proposals", []) for e in entries}
        self.hits = 0
        self.misses = 0

    def ask(self, task: str, ticket: str, rows: list[list[Any]]) -> Data:
        key = digest(rows)
        if key in self.lookup:
            self.hits += 1
        else:
            self.misses += 1
        return {"proposals": self.lookup.get(key, [])}


def run(seed: int, side: int, records: list[Data], rows: list[Data]) -> Data:
    materials = list(courses(seed, side))
    answer = []
    cache = []
    offset = 0
    for r in rows:
        n = r["calls"]
        cache.append(records[offset : offset + n])
        offset += n
    require(offset == len(records), "missing hints")

    def law(i: int):
        t = materials[i]
        return environment(t["family"], t["symbol"], t["invert"])

    for j, (left, right) in enumerate(PAIRS):
        target = project(
            Random(f"paired-transfer.{seed}.{j}"), "joint", funded=True, calls=0, count=16
        )
        one, two = law(left), law(right)

        def joint(x: str) -> int:
            return one(x) ^ two(x)

        results: Data = {}
        for group, indices in (
            ("both", (left, right)),
            ("left", (left,)),
            ("right", (right,)),
            ("neither", ()),
        ):
            a = Agent()
            learned = []
            for k in indices:
                hints = CachedFeatures(cache[k])
                previous = checked(a, materials[k]["waves"][0], law(k), hints)
                learned.append(
                    {
                        "rule": previous["tested"],
                        "component": previous["component"],
                        "hits": hints.hits,
                        "misses": hints.misses,
                        "retired": previous["retired"],
                        "cost": previous["total"],
                    }
                )
            a = Agent.load(a.export())
            result = checked(a, target, joint)
            require(not result["study_calls"], "proposal leaked into transfer")
            test = outside(result["tested"], joint)
            results[group] = {
                "parents": learned,
                "new": result["tested"],
                "origin": result["origin"],
                "transfer": test,
                "exact": bool(test and not test["errors"] and not result["retired"]),
                "cost": result["total"],
                "tip": result["tip"],
            }
        both = results["both"]

        def features(r: Data | None) -> set[str]:
            return set(map(digest, r["features"])) if r else set()

        x, y = [
            features(t["rule"]) | ({digest(t["component"])} if t["component"] else set())
            for t in both["parents"]
        ]
        z = features(both["new"])
        success = bool(
            both["exact"]
            and (z & (x - y))
            and (z & (y - x))
            and not any(results[t]["exact"] for t in ("left", "right", "neither"))
            and all(not p["retired"] for p in both["parents"])
        )
        answer.append(
            {
                "sources": [rows[left]["family"], rows[right]["family"]],
                "result": results,
                "requires_both": success,
            }
        )
    return {"cases": answer, "combined": sum(bool(item["requires_both"]) for item in answer)}
