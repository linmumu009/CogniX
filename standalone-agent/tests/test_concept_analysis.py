"""Separate checks for the retrospective analyses. The frozen study is unchanged."""

from __future__ import annotations

from collections import Counter
from copy import deepcopy
import json
import unittest

from checks import concept_files
from checks import concept_limits as limits
from checks import concept_scope as scope
from checks import concept_stats as stats
from checks.concept_review import CheapestStudy
from concepts.history import import_reviews
from concepts.machines import programs


class Coverage(unittest.TestCase):
    def test_independent_laws_cover_every_nonempty_language(self):
        entries = list(scope.worlds())
        self.assertEqual(
            Counter(label for label, _ in entries),
            {"study": 32, "other_varying": 14, "other_flat": 16},
        )
        catalogue = [p.describe() for p in programs()]
        covered = set()
        for _, w in entries:
            matches = {p["id"] for p in catalogue if w.counterexample(p, 1) is None}
            self.assertTrue(matches)
            self.assertTrue(covered.isdisjoint(matches))
            covered.update(matches)
        self.assertEqual(covered, {p["id"] for p in catalogue})

    def test_first_symbol_can_be_the_only_unobserved_disagreement(self):
        # Always zero and exactly one symbol read. Neither depends on bit value.
        only_one = scope.World((1, 2, 2), (1, 2, 2), (0, 1, 0))
        zero = {"start": 0, "output": [0], "next": [[0, 0]]}
        self.assertEqual(only_one.counterexample(zero, 1), "0")
        self.assertIsNone(only_one.counterexample(zero, 2))

    def test_fair_bits_preserve_public_task_except_values(self):
        jobs = scope.jobs()
        for a, b in zip(jobs["uniform_count"], jobs["fair_bits"], strict=True):
            changed = deepcopy(a)
            for item, other in zip(changed["items"], b["items"], strict=True):
                self.assertEqual(len(item["x"]), len(other["x"]))
                item["x"] = other["x"]
            self.assertEqual(changed, b)
            self.assertNotEqual(a, b)


class Evidence(unittest.TestCase):
    def test_physical_copies_learn_and_replace_without_manual_teaching(self):
        result = concept_files.run()
        self.assertEqual(
            result["totals"], {"delivery": 298, "research": 28, "blank": 358, "restarts": 67}
        )
        jobs = result["jobs"]
        self.assertIsNone(jobs[0]["prior"])
        self.assertEqual([r["job"] for r in jobs if r["binding"]["state"] == "withdrawn"], [34])
        self.assertEqual(jobs[32]["binding"]["state"], "original")
        self.assertNotEqual(jobs[33]["prior"], jobs[33]["program"])
        self.assertEqual(jobs[33]["program"], jobs[-1]["program"])
        for r in jobs:
            for e in r["experiments"]:
                if e["change"] == "validated":
                    self.assertEqual(e["predictions"], [v for _, v in e["observations"]])

    def test_original_contrast_survives_an_independent_positional_challenge(self):
        r = limits.trial((0, 1, 5), "010", 0, [w for _, w in scope.worlds()])
        self.assertEqual(r, json.loads(json.dumps(r)))
        self.assertEqual(r["pair"], ["0000000111", "0100000111"])
        self.assertEqual(r["prior_status"], "unexplained")
        (a, x), (b, y) = r["counterexample"]
        self.assertEqual(a.count("1"), b.count("1"))
        self.assertNotEqual(x, y)
        self.assertEqual(r["new_witness"], 2)

    def test_control_keeps_grant_and_eligibility_limits(self):
        b = CheapestStudy()
        import_reviews(
            b,
            [
                {
                    "scope": "first",
                    "criterion": "test",
                    "fields": list("abc"),
                    "observations": [["000", 0], ["001", 1]],
                }
            ],
        )
        self.assertIsInstance(b.fork(), CheapestStudy)
        self.assertEqual(b.propose("test", "next", [3], 20)["status"], "blocked")
        self.assertEqual(b.propose("test", "next", [4, 2, 3], 3)["status"], "over_budget")
        self.assertEqual(b.propose("test", "next", [4, 2, 3], 20)["cost"], 4)

    def test_recovery_can_cost_a_second_investment(self):
        r = stats.break_even([[-1, 2, -1, 1], [-2, 5, 1, 1]])
        self.assertEqual(r["every"], {"first_positive": 2, "positive_until_end_from": 4})
        self.assertEqual(r["pooled"], {"first_positive": 2, "positive_until_end_from": 2})
        self.assertIsNone(stats.break_even([[1, -1]])["every"]["positive_until_end_from"])

    def test_archive_check_rejects_unpaid_duplicate_and_late_paths(self):
        t = {"items": [{"cost": 1}, {"cost": 2}, {"cost": 3}], "budget": 6, "goal": {"at_least": 1}}
        y = [0, 1, 0]
        self.assertEqual(stats.certificate(t, [0, 1], y, 3), "01")
        for p, c in [([1], 1), ([0, 0, 1], 4), ([0, 2], 4), ([1, 0], 3), ([-1, 1], 5)]:
            with self.assertRaises(AssertionError):
                stats.certificate(t, p, y, c)
        self.assertEqual(stats.certificate(t, [2, 0, 1], [0, 0, 0], 6), "000")

    def test_recompute_authorized_costs_and_late_withdrawal(self):
        r = stats.analyze()
        self.assertEqual(r["stable"]["horizon"]["24"]["net"], 396)
        self.assertEqual(r["streams"]["96"]["net"], 3360)
        self.assertEqual(r["break_even"]["every"]["positive_until_end_from"], 51)
        self.assertEqual(
            r["prior_to_withdrawal"], {"observed_conflict": 7, "only_unseen_conflict": 9}
        )
        self.assertEqual([s["unseen_changes"] for s in r["longest"]["steps"]], [6, 9, 7, 4, 4])
