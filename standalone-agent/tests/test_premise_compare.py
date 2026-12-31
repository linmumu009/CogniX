"""Checks for complete finite domains, minimized contrast and an actual regression pair."""

from copy import deepcopy
from itertools import combinations
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

from checks.premises.tasks import obj, pick
from discovery.record import encode
from premise_finite import domain
from premise_compare import explain, compare_all
import probe_premises as cli

HOME = Path(__file__).resolve().parents[1] / "examples"


class ExplicitDomain(TestCase):
    def test_unknown_is_not_evidence(self):
        spec = obj(x=pick("a", "b"), y=pick(0, 1))
        self.assertEqual(explain(spec, {0, 1}, {2, 3})["free"], ["y"])
        partial = explain(spec, {0, 1}, {2})
        self.assertEqual(partial["when"], {"y": 0})
        self.assertIsNone(explain(spec, {0}, {3}))
        self.assertIsNone(explain(spec, {0, 1, 2, 3}, set()))
        with self.assertRaises(ValueError):
            explain(spec, {0}, {0, 2})
        with self.assertRaises(ValueError):
            explain(spec, {0}, {5})

    def test_minimality_for_every_boolean_function_on_three_inputs(self):
        spec = obj(a=pick(True, False), b=pick(True, False), c=pick(True, False))
        points = domain(spec)
        for mask in range(1, 255):
            passed = {i for i in range(8) if (1 << i) & mask}
            failed = set(range(8)) - passed
            result = explain(spec, passed, failed)
            self.assertIsNotNone(result)
            self.assertIn(result["failure"], failed)
            self.assertIn(result["control"], passed)
            key = result["parameter"]
            when = result["when"]

            def valid(fixed):
                selected = [
                    i
                    for i, v in enumerate(points)
                    if all(v[k] == points[result["failure"]][k] for k in fixed)
                ]
                for i in selected:
                    expected = passed if points[i][key] == result["from"] else failed
                    if i not in expected:
                        return 0
                return len(selected) // 2

            self.assertEqual(valid(when), result["pairs"])
            for n in range(len(when)):
                for subset in combinations(sorted(set(points[0]) - {key}), n):
                    self.assertEqual(valid(subset), 0)

    def test_distinct_typed_values(self):
        spec = obj(a=pick(False, 0, 1, True))
        claim = explain(spec, {0, 3}, {1, 2})
        self.assertEqual(encode(claim["from"]), "false")
        self.assertEqual(encode(claim["to"]), "0")
        with self.assertRaises(ValueError):
            cli.schema_weight(pick(2**53))

    def test_repair_before_and_after(self):
        job, files, code = cli.inputs(HOME / "premise_delivery.json")
        previous = (HOME / "premise_previous.js").read_text("utf8")
        with self.assertRaises(ValueError):
            compare_all(job, files, code)
        r = compare_all(job, files, code, previous, authorized=True)
        self.assertEqual(
            r["prior"]["counts"],
            {"stable": 6, "fixed": 3, "introduced": 3, "persistent": 0, "unknown": 0},
        )
        self.assertEqual(r["prior"]["condition"]["pairs"], 3)
        self.assertEqual(r["condition"]["free"], ["count"])
        self.assertEqual(r["status"], "confirmed")
        self.assertTrue(r["proof"])
        passed = compare_all(job, files, job.legacy, authorized=True)
        self.assertEqual(passed["status"], "bounded_match")
        self.assertEqual(passed["counts"]["same"], 12)

    def test_repeat_disagreement_is_undetermined(self):
        job, files, _ = cli.inputs(HOME / "premise_delivery.json")
        x = {"state": "same", "reference": {"value": {"output": 1}}}
        y = deepcopy(x)
        y["state"] = "different"
        with patch.object(cli.Bench, "green", return_value=[x]), patch.object(
            cli.Bench, "read", side_effect=[[x] * 12, [y] + [x] * 11]
        ):
            result = compare_all(job, files, job.legacy, authorized=True)
        self.assertEqual(result["status"], "undetermined")
        self.assertEqual(result["counts"]["unknown"], 1)

    def test_final_check_does_not_count_a_hold_as_a_fix(self):
        from checks.premise_review.finite import recount
        from checks.premise_review.reach import summarize

        rows = [{"trial": {"key": k}} for k in ("u", "v")]
        decisions = {
            "public": {"action": "keep", "state": "miss"},
            "fixed.local": {"action": "hold", "state": "hold"},
            "joint.local": {"action": "replace", "state": "good"},
        }
        first = {"program": "a", "status": "confirmed", "check_cells": 15}
        other = {
            "program": "b",
            "status": "bounded_match",
            "check_cells": 10,
            "comparison": {"diagnostic_cells": 4},
        }
        evidence = {"start": first, "fixed": other, "joint": other}
        out = recount(
            rows, {k: {"arms": decisions} for k in ("u", "v")}, {k: evidence for k in ("u", "v")}
        )
        self.assertEqual(out["paths"]["fixed.local"], {"n": 2, "prior_hold": 2})
        self.assertEqual(out["paths"]["joint.local"]["bounded_match"], 2)
        self.assertEqual(out["cost"], {"cells": 50, "prior": 8})
        self.assertEqual(out["programs"], 2)
        self.assertEqual(out["replacements"], 1)
        ranks = summarize({"e": {"size": 9, "fixed": [4, 7], "local": [0, 1]}}, 2)
        self.assertEqual(ranks["fixed"]["6"]["found"]["total"], 1)
        self.assertEqual(ranks["local"]["6"]["measured"]["total"], 9)
