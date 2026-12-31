"""Counterexample retention across controlled, owner-authorized scope extensions."""
from __future__ import annotations
from copy import deepcopy
from dataclasses import replace
import unittest

from adjudication.mandate import Mandate, Rule
from checks.duty_review import boundary, priority, contrast
from decision_agent.model import parse_json
import review_extension as policy


def contract(n=1, expect=True):
    return Mandate.issue(
        "acceptance",
        {"x": [0, 1, 2]},
        ("value", "comment"),
        (Rule("caller", "must", lambda v: {"value": expect} if v[0] <= n else {}),),
        "common environment",
        str(n),
    )


def sensor(bad=(), drift=False):
    controls = 0

    def observe(stage, points):
        nonlocal controls
        if stage == "control":
            controls += 1
        if stage == "disable":
            return [{"value": {"missing_module": "disabled"}} for _ in points]
        return [
            {"value": {"value": n not in bad, "comment": controls if drift else 0}}
            for (n,) in points
        ]

    return observe


class AdditionalReview(unittest.TestCase):
    def test_no_promotion_of_a_question_to_authority(self):
        old, new = contract(), contract(2)
        before = policy.run(old, old, "r", sensor([2]))
        self.assertFalse(before["veto"])
        short = policy.run(old, new, "r", sensor([2]), 1)
        self.assertFalse(short["veto"])
        self.assertEqual(short["verdict"], "unresolved")
        self.assertEqual(short["residual"], 1)
        shown = policy.run(old, new, "r", sensor([2]), 2)
        self.assertEqual(policy.verify(old, new, "r", shown, 2), "confirmed")
        self.assertEqual(shown["history"][-1]["region"], "additional")
        self.assertEqual(len(shown["history"]), 2)
        kept = policy.run(old, new, "r", sensor([1, 2]), 2)
        self.assertTrue(kept["veto"])
        self.assertEqual(len(kept["history"]), 1)

    def test_new_trigger_does_not_survive_a_changed_control(self):
        d = policy.run(contract(), contract(2), "r", sensor([2], True), 2)
        self.assertEqual(d["verdict"], "control_failure")
        self.assertFalse(d["veto"])

    def test_no_license_from_stale_or_incomplete_evidence(self):
        original = contract()
        more = contract(2)
        d = policy.run(original, more, "r", sensor([2]), 2)
        self.assertRaises(ValueError, policy.verify, original, more, "different", d, 2)
        self.assertRaises(ValueError, policy.verify, original, more, "r", d, 1)
        for field, value in (("veto", False), ("residual", 10), ("verdict", "no_witness")):
            self.assertRaises(
                ValueError, policy.verify, original, more, "r", {**d, field: value}, 2
            )
        bad = deepcopy(d)
        bad["history"][1]["review"]["events"].pop()
        self.assertRaises(ValueError, policy.verify, original, more, "r", bad, 2)

    def test_only_expansion_of_the_prior_input_scope(self):
        old = contract()
        for other in (contract(0), contract(2, False), replace(old, scope="different")):
            self.assertRaises(ValueError, policy.schedule, old, other, 2)
        for limit in (-1, True, 1040):
            self.assertRaises(ValueError, policy.schedule, old, old, limit)
        for points in (((1,), (1,)), ((0,),), ((2,),), ((3,),)):
            self.assertRaises(ValueError, policy.projected, old, points)
        d = policy.run(old, old, "r", sensor(), 0)
        self.assertFalse(d["veto"])
        self.assertEqual(d["cells"], 0)
        self.assertGreater(d["residual"], 0)

    def test_irreducible_alias_and_a_simultaneous_overreach(self):
        a = parse_json(boundary.REPLAY.read_text("utf8"))
        self.assertNotIn("matched_disagreement", a["counts"])
        self.assertEqual(a["counts"]["different_disagreement"], 3)
        self.assertEqual([x["outcomes"][0] for x in a["differences"]], [False] * 3)
        self.assertTrue(all(x["outcomes"][2] is False for x in a["differences"]))
        t = a["reports"]
        self.assertTrue(t["paid"]["decisions"]["declared_sweep"]["veto"])
        self.assertFalse(t["paid"]["decisions"]["none_sweep"]["veto"])
        self.assertTrue(t["upstream"]["decisions"]["all_sweep"]["veto"])
        self.assertFalse(t["upstream"]["decisions"]["declared_sweep"]["veto"])
        self.assertEqual(t["paid"]["history"]["prior"], "pass")
        self.assertEqual(
            [t["paid"]["history"][str(i)] for i in range(1, 5)],
            ["pass", "mismatch", "pass", "pass"],
        )

    def test_adding_a_duty_can_change_what_a_cost_limited_plan_misses(self):
        a = parse_json(priority.FILE.read_text("utf8"))
        counts = a["historical"]["limits"]
        for results in counts.values():
            self.assertEqual(results["prior_lost_on_protected"], 0)
            self.assertEqual(results["n"], 124)
        self.assertGreater(counts["4"]["prior_lost_on_rerank"], 0)
        self.assertGreater(counts["4"]["missed_if_protected"], 0)
        r = a["postmortem"]["reports"]
        self.assertEqual(r["start"]["region"], "retained")
        self.assertEqual(r["paid"]["region"], "additional")
        self.assertTrue(r["start"]["veto"] and r["paid"]["veto"])
        self.assertFalse(r["upstream"]["veto"])
        self.assertGreater(r["upstream"]["residual"], 0)

    def test_extra_inputs_are_separate_from_original_driver_or_grid(self):
        grid = {k: contrast.inputs(k) for k in contrast.ARGS}
        self.assertEqual(len(grid), 16)
        self.assertGreater(sum(len(points) for _, points in grid.values()), 500)
        self.assertTrue(
            all(isinstance(a, bool) and isinstance(b, bool) for a, b, _, _ in grid["eof"][1])
        )


if __name__ == "__main__":
    unittest.main()
