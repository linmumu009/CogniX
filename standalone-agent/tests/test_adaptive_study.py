"""The follow-up planner may restrict a study. It cannot add permission or certify a claim."""

from __future__ import annotations

from copy import deepcopy
from itertools import product
from random import Random
from unittest import TestCase

from adaptive_study import design, saving_bound, schedule
from checks.discovery.oracle import checked
from checks.discovery.performance import reference
from checks.discovery.suspicion import scaled
from checks.discovery.worlds import project
from checks.transfer_review import far
from checks.transfer_review.sequence import manifests
from discovery.agent import Agent
from discovery.features import Rule, load_expr

TRIPLE = ["any", ["and", "i3", ["and", "i1", "i2"]]]


def contains(x: str) -> int:
    return int("111" in x)


def flip(x: str) -> int:
    return contains(x) ^ int(x[2])


class Seed:
    def ask(self, task, ticket, rows):
        return {"proposals": [TRIPLE]}


def trained():
    a = Agent()
    first = project(Random(19), "legacy", funded=True, count=12)
    checked(a, first, contains, Seed())
    work = manifests(14, {"family": "seed", "waves": [first]}, contains, 2)
    report = checked(
        a,
        {"work": scaled(work, 48), "study": {"widths": [], "budget": 0, "price": 8, "calls": 0}},
        flip,
    )
    assert report["retired"]
    return a


class PlanningTests(TestCase):
    def test_first_distinguishing_lengths(self):
        old = Rule((load_expr(TRIPLE),), (0, 1))
        self.assertEqual(design(old, [3], [4, 5, 6, 7], 208), [4, 6, 7])
        self.assertFalse(design(old, [3], [4, 5, 6, 7], 207))
        self.assertFalse(design(old, [3], [4, 5, 6, 8], 600))
        self.assertEqual(design(old, [1], [4, 5, 6, 7], 208), [4, 5, 6, 7])

    def test_same_authority_different_experiment(self):
        a = trained()
        future = project(Random(112), "legacy", funded=True, calls=0, count=24)
        frozen = deepcopy(future)
        plan = schedule(a, future, economize=False)
        self.assertEqual(frozen, future)
        self.assertEqual(plan["positions"], [3])
        self.assertEqual(plan["brief"]["study"]["widths"], [4, 6, 7, 8, 9, 10])
        baseline = checked(Agent.load(a.export()), future, flip)
        self.assertIsNone(baseline["tested"])
        result = checked(a, plan["brief"], flip)
        self.assertEqual(result["study_cost"], 208)
        self.assertFalse(result["retired"])
        self.assertEqual(result["study_calls"], 0)
        self.assertEqual(set(result["origin"]), {"library", "local"})

    def test_conditional_bound_can_prevent_a_loss(self):
        a = trained()
        t = project(Random(112), "legacy", funded=True, calls=0, count=24)
        p = schedule(a, t)
        self.assertEqual(p["reason"], "insufficient_return")
        self.assertFalse(p["brief"]["study"]["widths"])
        self.assertEqual(p["brief"]["work"], t["work"])
        t["work"] = scaled(t["work"], 12)
        high = schedule(a, t)
        self.assertEqual(high["reason"], "changed_lengths")
        self.assertEqual(high["complete_cost"], 208)

    def test_no_inference_after_evidence_revocation(self):
        a = trained()
        t = project(Random(20), "other", funded=True, calls=0, count=12)
        self.assertEqual(schedule(a, t)["reason"], "no_related_contradiction")
        a.invalidate(a.export()["events"][0]["brief"]["work"]["present"]["scope"])
        self.assertEqual(schedule(a, t)["reason"], "no_related_contradiction")

    def test_unlicensed_short_words(self):
        a = trained()
        t = project(Random(18), "legacy", funded=False, count=5)
        self.assertEqual(schedule(a, t)["brief"], t)
        self.assertIsNone(saving_bound(Rule((17,), (0, 1)), 2, 0, t["work"]))

    def test_vectorized_interpreter_matches_every_word(self):
        rule = {
            "features": [TRIPLE, ["odd", ["or", ["not", "j2"], "i3"]], -1],
            "table": [0, 1, 1, 0, 1, 1, 1, 0],
        }
        ref = reference(rule)
        for n in range(3, 11):
            self.assertEqual(far.labels(ref, n), far.table(rule, n))
            for i in range(n):
                bits = far.column(n, i)
                self.assertEqual(
                    [bits >> j & 1 for j in range(1 << n)],
                    [int(x[i]) for x in product("01", repeat=n)],
                )
