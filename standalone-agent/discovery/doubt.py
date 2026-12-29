"""Price information for a fixed queue of simultaneous assignments.

Only two orders are deployable. Countermodels inform the keep/suspend decision
and experimental design. They are never used as substitutes for audited rules.
"""

from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
from typing import Protocol

from concepts.task import Task
from inquiry.records import check
from .features import Data


class Predictor(Protocol):
    @property
    def table(self) -> tuple[int, ...]:
        ...

    @property
    def minimum(self) -> int:
        ...

    def code(self, x: str) -> int:
        ...

    def predict(self, x: str) -> int:
        ...


def fraction(cost: int, mass: int) -> list[int]:
    f = Fraction(cost, mass)
    return [f.numerator, f.denominator]


def predictions(t: Task, rule: Predictor | None) -> tuple[int, ...]:
    if not rule or len(t.columns) < rule.minimum:
        return ()
    return tuple(rule.predict(x) for x in t.words)


@dataclass(frozen=True)
class Order:
    cheap: tuple[int, ...]
    preferred: tuple[int, ...]
    forecast: tuple[int, ...]

    @classmethod
    def build(cls, t: Task, rule: Predictor | None) -> Order:
        indices = range(len(t.ids))
        cheap = tuple(sorted(indices, key=lambda i: t.costs[i]))
        p = predictions(t, rule)
        if p and t.threshold is not None and len(set(p)) == 2:
            target = int(t.threshold <= len(t.ids) - t.threshold + 1)
            return cls(cheap, tuple(sorted(cheap, key=lambda i: p[i] != target)), p)
        return cls(cheap, cheap, p)

    def price(self, t: Task, outcomes: tuple[int, ...], use: bool) -> int:
        yes = t.threshold or 0
        no = len(outcomes) - yes + 1
        cost = 0
        if not use or not self.forecast:
            todo = self.cheap
        else:
            todo = self.preferred
        for i, j in enumerate(todo):
            cost += t.costs[j]
            yes -= outcomes[j]
            no -= 1 - outcomes[j]
            if t.threshold and (not yes or not no):
                return cost
            if use and self.forecast and self.forecast[j] != outcomes[j]:
                # One counterexample ends reliance even within the assignment.
                paid = set(todo[: i + 1])
                for k in self.cheap:
                    if k not in paid:
                        cost += t.costs[k]
                        yes -= outcomes[k]
                        no -= 1 - outcomes[k]
                        if t.threshold and (not yes or not no):
                            break
                return cost
        return cost


def rivals(rule: Predictor, words: tuple[str, ...]) -> list[tuple[int, ...]]:
    """Generate changes of output cell, polarity and input context without using observations."""
    codes = tuple(rule.code(x) for x in words)
    old = tuple(rule.table[i] for i in codes)
    result = [old, tuple(1 - v for v in old)]
    for i in range(len(rule.table)):
        result.append(tuple(v ^ int(k == i) for k, v in zip(codes, old)))
    for j in range(min(3, min(map(len, words)))):
        for i in (j, -j - 1):
            for bit in "01":
                result.append(tuple(v ^ int(x[i] == bit) for v, x in zip(old, words)))
    return list(dict.fromkeys(result))


class Audit:
    """Exact finite expected observation cost, conditional on the stated model of change."""

    def __init__(
        self,
        rule: Predictor,
        present: Task,
        jobs: list[Task],
        allowed: tuple[int, ...],
        hazard: tuple[int, int],
    ):
        a, b = hazard
        check(type(a) is int and type(b) is int and 0 < a < b <= 10000, "invalid prior")
        check(
            len(allowed) <= 12
            and len(set(allowed)) == len(allowed)
            and all(
                0 <= j < len(present.ids) and present.ids[j] not in present.blocked for j in allowed
            ),
            "invalid experiment menu",
        )
        check(
            min([len(t.columns) for t in [present, *jobs]]) >= rule.minimum,
            "feature outside domain",
        )
        self.t = present
        self.allowed = allowed
        words = tuple(dict.fromkeys(x for t in (present, *jobs) for x in t.words))
        index = {x: i for i, x in enumerate(words)}
        self.scenarios = rivals(rule, words)
        self._index = index
        self.weights = ((b - a) * (len(self.scenarios) - 1),) + (a,) * (len(self.scenarios) - 1)
        self.full = (1 << len(self.weights)) - 1
        self.ones = tuple(
            sum(1 << i for i, v in enumerate(self.scenarios) if v[index[x]]) for x in present.words
        )
        self.bills = []
        for job in jobs:
            order = Order.build(job, rule)
            values = [tuple(v[index[x]] for x in job.words) for v in self.scenarios]
            self.bills.append(
                [(order.price(job, y, False), order.price(job, y, True)) for y in values]
            )
        self._terminals: dict[int, tuple[int, tuple[bool, ...]]] = {}
        self._cache: dict[tuple[int, int], tuple[int, int | None]] = {}

    def support(self, observations: list[tuple[str, int]]) -> Data:
        """Count possible campaigns after all receipts, including concurrent jobs."""
        matches = [all(v[self._index[x]] == bit for x, bit in observations) for v in self.scenarios]
        return {
            "original": matches[0],
            "alternatives": len(matches) - 1,
            "remaining": sum(matches[1:]),
        }

    def filter(self, observations: dict[int, int]) -> int:
        live = self.full
        for i, value in observations.items():
            live &= self.ones[i] if value else ~self.ones[i]
        return live

    def mass(self, live: int) -> int:
        return sum(v for i, v in enumerate(self.weights) if live >> i & 1)

    def stop(self, live: int) -> tuple[int, tuple[bool, ...]]:
        if live not in self._terminals:
            total = 0
            keep = []
            for costs in self.bills:
                neutral = use = 0
                for j, (p, q) in enumerate(costs):
                    if live >> j & 1:
                        neutral += self.weights[j] * p
                        use += self.weights[j] * q
                prefer = bool(live & 1) and use < neutral
                total += use if prefer else neutral
                keep.append(prefer)
            self._terminals[live] = (total, tuple(keep))
        return self._terminals[live]

    def split(self, live: int, i: int) -> tuple[int, int]:
        return live & ~self.ones[i], live & self.ones[i]

    def solve(self, live: int, left: int) -> tuple[int, int | None]:
        if (live, left) in self._cache:
            return self._cache[live, left]
        value = self.stop(live)[0]
        pick = None
        if live & 1 and live > 1 and left > 0 and value:
            mass = self.mass(live)
            for i in self.allowed:
                price = self.t.costs[i]
                zero, one = self.split(live, i)
                if price > left or not (zero and one):
                    continue
                both = (
                    self.solve(zero, left - price)[0]
                    + self.solve(one, left - price)[0]
                    + price * mass
                )
                if both < value:
                    value, pick = both, i
        self._cache[live, left] = (value, pick)
        return value, pick

    def plan(self, paid: dict[int, int], left: int, policy: str = "value") -> Data:
        check(type(left) is int and left >= 0, "bad research balance")
        check(policy in ("value", "never", "always"), "unknown audit policy")
        live = self.filter(paid)
        weight = self.mass(live)
        stop, modes = self.stop(live)
        base: Data = {
            "survivors": live.bit_count(),
            "old_consistent": bool(live & 1),
            "modes": list(modes),
        }
        if not live & 1:
            return {
                **base,
                "status": "withdrawn",
                "reason": "contradiction" if live else "outside_scenarios",
            }
        value, index = self.solve(live, left)
        base.update(
            stopping_cost=fraction(stop, weight),
            optimal_cost=fraction(value, weight),
            net_value=fraction(stop - value, weight),
        )
        if policy == "never":
            return {**base, "status": "stop", "reason": "control"}
        if policy == "always":
            # Positive control: maximize the balanced split per unit of cost,
            # even when the outcome makes no difference to future assignments.
            options = []
            for i in self.allowed:
                zero, one = self.split(live, i)
                if zero and one and self.t.costs[i] <= left:
                    options.append(
                        (-Fraction(self.mass(zero) * self.mass(one), self.t.costs[i]), i)
                    )
            index = min(options)[1] if options else None
        if index is None:
            return {**base, "status": "stop", "reason": "no_gain" if left else "no_budget"}
        price = self.t.costs[index]
        branches = []
        for part in self.split(live, index):
            rest, next_check = self.solve(part, left - price)
            branches.append(
                {
                    "probability": fraction(self.mass(part), weight),
                    "old_consistent": bool(part & 1),
                    "future_cost": fraction(rest, self.mass(part)),
                    "reuse_count_if_stopped": sum(self.stop(part)[1]),
                    "optimal_next": self.t.ids[next_check] if next_check is not None else None,
                }
            )
        return {
            **base,
            "status": "ask",
            "item": self.t.ids[index],
            "cost": price,
            "branches": branches,
        }
