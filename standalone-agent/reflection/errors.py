"""A past error pattern is a candidate for investigation, never evidence for a verdict."""

from __future__ import annotations

from dataclasses import dataclass
from itertools import zip_longest
from typing import Iterable

from concepts.task import Task
from discovery.doubt import Audit, Order
from discovery.features import Rule, fit, load_expr
from discovery.record import Data, digest
from relations.pairs import separate, vocabulary


@dataclass(frozen=True)
class Concern:
    criterion: str
    tested: Rule
    residual: Rule
    source: str
    train: int
    review: int
    width: int

    def describe(self) -> Data:
        return {
            **vars(self),
            "residual": self.residual.describe(),
            "tested": self.tested.describe(),
        }


def observations(work: Data, report: Data, old: Rule) -> Iterable[tuple[str, int]]:
    """Get only uniquely scoped, paid readings from a previously replayed session."""
    for i, (job, item) in enumerate(
        zip([work["present"], *work["queue"]], [report["delivery"], *report["queue"]], strict=True)
    ):
        words = {r["id"]: r["x"] for r in job["items"]}
        for key, y in item["readings"] + ([] if i else report["probes"]):
            x = words[key]
            yield x, old.predict(x) ^ y


def induce(errors: Iterable[tuple[str, int]]) -> tuple[Rule, int, int, int] | None:
    data: dict[str, int] = {}
    for x, y in errors:
        if data.setdefault(x, y) != y:
            return None
    widths = {len(x) for x in data}
    if len(widths) < 3:
        return None
    n = max(widths)
    # No review outcomes reach the generator or the choice between hypotheses.
    train = {x: y for x, y in data.items() if len(x) < n}
    if len(train) < 12 or min(sum(train.values()), len(train) - sum(train.values())) < 3:
        return None
    # A prefix of a length-sorted history can alias left and right positions.
    # Interleave lengths, order within each by input only, and test the chosen
    # hypothesis on every training observation before consulting the holdout.
    groups = [sorted((x for x in train if len(x) == k), key=digest) for k in sorted(widths - {n})]
    selected = [x for layer in zip_longest(*groups) for x in layer if x is not None][:160]
    rows = [[x, train[x]] for x in selected]
    roots, _ = separate(rows, vocabulary(rows))
    if not roots:
        return None
    rule = fit(train, tuple(map(load_expr, roots)))
    if rule is None:
        return None
    review = {x: y for x, y in data.items() if len(x) == n}
    if (
        len(review) < 6
        or {rule.code(x) for x in review} != set(range(len(rule.table)))
        or any(rule.predict(x) != y for x, y in review.items())
    ):
        return None
    return rule, len(train), len(review), n


def discover(work: Data, report: Data, stamp: str) -> Concern | None:
    support = report.get("support")
    if not report.get("retired") or not support or support["remaining"] or not report.get("tested"):
        return None
    base = report["tested"]
    old = Rule(tuple(map(load_expr, base["features"])), tuple(base["table"]))
    result = induce(observations(work, report, old))
    if result is None:
        return None
    e, a, b, n = result
    return Concern(work["present"]["criterion"], old, e, stamp, a, b, n)


class LearnedAudit(Audit):
    """Keep the old total mass of change. Add only distinct predictions from paid history."""

    def __init__(
        self,
        rule: Rule,
        present: Task,
        jobs: list[Task],
        allowed: tuple[int, ...],
        hazard: tuple[int, int],
        concerns: tuple[Concern, ...],
    ):
        super().__init__(rule, present, jobs, allowed, hazard)
        self.prior_sources: list[str] = []
        words = tuple(self._index)
        for case in concerns:
            if case.criterion != present.criterion:
                continue
            if min(map(len, words)) < max(case.residual.minimum, case.tested.minimum):
                continue
            # Relearning can compress a four-cell table to two cells. Transfer
            # only when predictions agree on every input in this deployment.
            if tuple(case.tested.predict(x) for x in words) != self.scenarios[0]:
                continue
            values = tuple(
                v ^ case.residual.predict(x) for v, x in zip(self.scenarios[0], words, strict=True)
            )
            if values in self.scenarios:
                continue
            self.prior_sources.append(case.source)
            self.scenarios.append(values)
            for t, costs in zip(jobs, self.bills, strict=True):
                order = Order.build(t, rule)
                bits = tuple(values[self._index[x]] for x in t.words)
                costs.append((order.price(t, bits, False), order.price(t, bits, True)))
        if self.prior_sources:
            a, b = hazard
            count = len(self.scenarios) - 1
            self.weights = ((b - a) * count,) + (a,) * count
            self.full = (1 << (count + 1)) - 1
            self.ones = tuple(
                sum(1 << i for i, r in enumerate(self.scenarios) if r[self._index[x]])
                for x in present.words
            )

    def plan(self, paid: dict[int, int], left: int, policy: str = "value") -> Data:
        out = super().plan(paid, left, policy)
        if self.prior_sources:
            out["past_exceptions"] = self.prior_sources.copy()
        return out
