"""Known outcomes for the stage-seven scorecard, including negative results."""

from __future__ import annotations

from copy import deepcopy
import csv
import unittest

from checks.green_review import outcomes, statistics, publish, pathways
from checks.responsibility.grading import costs, verify_block
from checks.responsibility.campaign import schedule, play, debit
from tests.test_green_review import VM, receipt, trial


def m(bad, flag, fix=False, hold=False, requests=0):
    before = {"old"} if bad else set()
    decision = "hold" if hold else "model" if fix else "keep"
    return {
        **costs([]),
        **outcomes.outcome(before, set() if fix else before, flag, decision),
        "elapsed_us": 0,
        "checks": 0,
        "cells": 0,
        "requests": requests,
        "total_tokens": requests * 2000,
    }


def cases():
    for i in range(16):
        for wave in (1, 2, 3):
            for bad in (True, False):
                fix = bad and i < 6
                suggested = bad or i == 3
                arm = {p: m(bad, False) for p in outcomes.POLICIES}
                arm["discover"] = m(bad, fix, fix, requests=1)
                arm["reading"] = m(
                    bad, suggested, fix=bad, hold=not bad and suggested, requests=1 + int(suggested)
                )
                yield {
                    "name": str(i),
                    "project": str(i % 2),
                    "wave": wave,
                    "arms": arm,
                    "start_revision": (i, bad),
                }


class Policy(unittest.TestCase):
    def test_compare_actual_outcomes_requires_all_four_and_separates_two_combinations(self):
        original = [{"key": "b", "arms": {a: {"events": i} for i, a in enumerate(outcomes.ARMS)}}]
        expanded = {a: {"events": i} for i, a in enumerate(outcomes.POLICIES)}
        data = [{"key": "b", "scores": {"formal": expanded}}]
        publish.compare_observed(original, data)
        for arm in outcomes.ARMS:
            bad = deepcopy(data)
            bad[0]["scores"]["formal"][arm]["events"] += 1
            with self.assertRaises(ValueError):
                publish.compare_observed(original, bad)
        for arm in outcomes.POLICIES:
            bad = deepcopy(data)
            bad[0]["scores"]["formal"].pop(arm)
            with self.assertRaises(ValueError):
                publish.compare_observed(original, bad)
        with self.assertRaises(ValueError):
            publish.compare_observed(original, [])

    def test_bad_ship_false_alarm_new_failure_and_wrong_hold(self):
        a = outcomes.outcome(set(), {"other"}, True, "model")
        self.assertEqual(
            [a[k] for k in ("false", "damaged", "changed_good", "lost", "escape", "new_failure")],
            [1] * 6,
        )
        b = outcomes.outcome(set(), set(), True, "hold")
        self.assertEqual(
            [b[k] for k in ("held_good", "damaged", "lost", "clean", "released")], [1, 0, 1, 0, 0]
        )
        c = outcomes.outcome({"old"}, {"old", "new"}, True, "revert")
        self.assertEqual([c[k] for k in ("new_failure", "fixed", "escape", "lost")], [1, 0, 1, 0])

    def test_cascade_selects_fixed_and_never_rescues_an_unresolved_fixed_case(self):
        row = {
            "arms": {a: {"alert": False, "outcome": "keep"} for a in outcomes.ARMS},
            "calls": [{"purpose": "design", "us": 1, "reply": {"total_tokens": 2}}],
        }
        row["arms"]["discover"] = {
            "alert": True,
            "outcome": "model",
            "investigations": [{"recommend": "keep"}],
        }
        raw = {a: {**costs([]), "requests": 2, "total_tokens": 3} for a in outcomes.ARMS}
        raw["fixed"] = costs([])
        grade = {"initial": {"fixed": {}}, "discover": {"fixed": {"new": "mismatch"}}}
        select = outcomes.choices(row, grade, raw)
        self.assertEqual(select["fixed_first"]["action"], "hold")
        self.assertEqual(select["if_suspect"]["price"]["requests"], 1)
        self.assertEqual(select["if_suspect"]["arm"], "public")
        row["arms"]["fixed"] = {"alert": True, "outcome": "hold"}
        select = outcomes.choices(row, grade, raw)
        self.assertEqual(select["fixed_first"]["action"], "hold")
        self.assertEqual(select["fixed_first"]["arm"], "fixed")
        self.assertEqual(select["fixed_first"]["price"]["requests"], 0)

    def test_signs_count_whole_tasks_and_require_all_conditions(self):
        main = statistics.paired_subset(list(cases()))
        pair = main["comparison"]["fixed"]
        self.assertEqual(pair["delta"], 18)
        self.assertEqual(pair["two_sided"], 2 / 64)
        self.assertEqual(pair["tasks"], {"tie": 10, "positive": 6, "negative": 0})
        self.assertEqual(main["drop_task"]["0"]["two_sided"], 2 / 32)
        self.assertEqual(main["totals"]["reading"]["held_good"], 3)
        self.assertTrue(statistics.gate(main)["positive"])
        for k, v in (
            ("false", 3),
            ("lost", 1),
            ("unknown", 1),
            ("total_tokens", 672001),
            ("requests", 193),
        ):
            altered = deepcopy(main)
            altered["totals"]["discover"][k] = v
            self.assertFalse(statistics.gate(altered)["positive"])
        main["waves"]["1"]["discover"]["clean"] = main["waves"]["1"]["fixed"]["clean"]
        self.assertFalse(statistics.gate(main)["positive"])

    def test_base_rates_keep_both_denominators(self):
        mixture = statistics.prevalence(list(cases()))
        self.assertEqual(mixture["discover"]["10"]["vs_fixed"], 3.75)
        self.assertEqual(mixture["discover"]["10"]["tokens_per_gain"], 533333)
        self.assertEqual(mixture["reading"]["10"]["false"], 990 / 16)
        self.assertLess(mixture["reading"]["10"]["vs_fixed"], 0)
        self.assertIsNone(mixture["reading"]["10"]["tokens_per_gain"])

    def test_no_formula_or_unexpected_shape_in_table(self):
        self.assertEqual(
            list(csv.DictReader(publish.csv_text([{"a": "hello", "b": "x,y"}]).splitlines())),
            [{"a": "hello", "b": "x,y"}],
        )
        for text in (" =1+1", "@x", "-1", "+1", "\rdata"):
            with self.assertRaises(ValueError):
                publish.csv_text([{"a": text}])
        with self.assertRaises(ValueError):
            publish.csv_text([{"a": 1}, {"b": 2}])

    def test_no_imputation(self):
        m = costs([{"us": 22, "reply": {"error": "timeout"}}])
        self.assertEqual((m["unknown"], m["requests"], m["total_tokens"]), (1, 1, 0))

    @unittest.skipUnless(VM, "needs VM for a known repair")
    def test_end_to_end_recompute_and_separate_generation(self):
        t = trial(1, "fault")
        r, versions = receipt(1, "fault")
        g = verify_block((t, r))
        spec = next(t for t in schedule() if t.panel == "fresh")

        def fail(k, i, j, q):
            return {"debit": debit(k, i, j, q, "fixture"), "us": 37, "reply": {"error": "timeout"}}

        bad, _ = play(spec, fail, "fixture")
        lost = verify_block((spec, bad))
        refs = {k: g[k]["revision"] for k in versions}
        compat = {
            "references": {t.key: refs},
            "versions": {k: {"suites": {}} for k in refs.values()},
            "balanced": [],
        }
        extras = {"extra": {k: {} for k in refs.values()}}
        extras["extra"][refs["discover"]] = {"later": "mismatch"}
        grades = {"blocks": [g, lost]}
        data = outcomes.cases([r, bad], grades, compat, extras)
        account = outcomes.paid([r, bad])
        outcomes.reconcile(data, account)
        self.assertEqual((account["total"]["unknown"], account["total"]["requests"]), (1, 2))
        self.assertEqual(len(publish.attempts(data)), 4)
        self.assertEqual(publish.draws([r, bad])[0]["response"], "timeout")
        self.assertEqual(outcomes.select(data, "paired", "broader"), [])
        keys = data[0]["scores"]
        self.assertTrue(keys["formal"]["discover"]["clean"])
        self.assertFalse(keys["additional"]["discover"]["clean"])
        self.assertEqual(keys["formal"]["if_suspect"]["escape"], 1)
        self.assertTrue(keys["formal"]["fixed_first"]["clean"])
        self.assertEqual(keys["formal"]["fixed_first"]["requests"], 0)
        flow = pathways.pathways(outcomes.select(data, "paired", "formal"))
        self.assertEqual(flow["rec_vs_alarm"], {"bad.keep.alarm": 1})
        self.assertEqual(flow["measurements"]["paired_evidence"], 1)
        account["total"]["requests"] += 1
        with self.assertRaises(ValueError):
            outcomes.reconcile(data, account)


if __name__ == "__main__":
    unittest.main()
