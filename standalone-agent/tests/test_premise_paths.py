"""Tests for the strictly matched discovery × recheck contrast."""

from unittest import TestCase
from checks.premises import tasks, pairs
from checks.premise_paths import decision, grading, campaign
from premise_agent.search import Search


class MatchedPaths(TestCase):
    def test_gate_uses_only_first_batch(self):
        job = tasks.get("term")
        code = pairs.controlled("term", False)
        s = Search(job, job.legacy, code)
        choices = s.choose("local", 6)
        first = [{"input": p["input"], "state": "same"} for p in choices[:3]]
        selection = decision.next_batch(job, code, first)
        self.assertIn(selection["mode"], ("joint", "local"))
        with self.assertRaises(ValueError):
            decision.next_batch(job, code, first[:2])
        confused = [dict(v, state="different") for v in first]
        with self.assertRaises(ValueError):
            decision.next_batch(job, code, confused)
        a = {
            "local": {"measurements": first + [{"input": {}, "state": "different"}]},
            "joint": {"measurements": first + [{"input": {}, "state": "same"}]},
        }
        self.assertEqual(decision.gate(job, code, a), selection)
        a["local"]["measurements"][3] = {"input": "not visible"}
        self.assertEqual(decision.gate(job, code, a), selection)

    def test_paths_share_controls_and_score(self):
        self.assertEqual(grading.decide({"reason": "keep"}, "fixed"), "keep")
        for status in ("no_repair", "witness", "retained", "acceptance"):
            self.assertEqual(grading.decide({"reason": status}, "local"), "hold")
        first = {
            "steps": {"follow": {"fixed": {"proof": 1}, "local": {"proof": None}}},
            "reason": "eligible",
        }
        self.assertEqual(grading.decide(first, "fixed"), "hold")
        self.assertEqual(grading.decide(first, "local"), "replace")

    def test_cost_removes_original_followup(self):
        path = {
            "policy": "joint",
            "release": "replace",
            "reason": "rechecked",
            "cells": 45,
            "steps": {
                "follow": {"fixed": {"cells": 7}, "joint": {"cells": 15}, "local": {"cells": 9}}
            },
        }
        restored = campaign.previous(path)
        self.assertEqual(restored["cells"], 30)
        self.assertEqual(restored["reason"], "eligible")
        self.assertNotIn("joint", restored["steps"]["follow"])
        with self.assertRaises(ValueError):
            campaign.no_call({})
