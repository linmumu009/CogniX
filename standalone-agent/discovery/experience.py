"""A criterion can learn its model of surprise from paid, adaptively selected data."""

from __future__ import annotations

from dataclasses import dataclass
from math import gcd

from .features import Data


RATES = (1, 5, 10, 20, 40, 80)  # percent, exchangeable campaign change rates


@dataclass(frozen=True)
class Experience:
    weights: tuple[int, ...] = (1,) * len(RATES)
    updates: int = 0
    missed: int = 0

    def hazard(self) -> list[int]:
        mass = sum(self.weights)
        # Round only for the public decision contract, never feed back a rounded posterior.
        units = sum(p * w for p, w in zip(RATES, self.weights)) * 100
        return [(units + mass // 2) // mass, 10000]

    def revise(self, support: Data | None) -> Experience:
        if not support:
            return self
        old = int(support["original"])
        count = support["alternatives"]
        compatible = support["remaining"]
        if not old and not compatible:
            return Experience(self.weights, self.updates, self.missed + 1)
        if old and count == compatible:
            return self
        # The policy is known conditional on earlier readings. No unobserved
        # label or counterfactual cost is used. Multiply each campaign once.
        scores = [
            w * ((100 - p) * old * count + p * compatible) for p, w in zip(RATES, self.weights)
        ]
        scale = gcd(*scores)
        return Experience(tuple(v // scale for v in scores), self.updates + 1, self.missed)
