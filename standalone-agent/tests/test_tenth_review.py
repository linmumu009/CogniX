"""Accountability checks with no dependence on real answers or external clients."""
from __future__ import annotations
from copy import deepcopy
from itertools import product
import unittest
from checks.tenth.design import Trial, execute
from checks.tenth.smoke import edits
from checks.tenth.sources import tree
from checks.tenth_review.account import inspect_call, cost
from checks.tenth_review.paired import symmetric_tail, paired
from checks.tenth_review.grading import moments
from checks.tenth_review.replay import one
from checks.tenth_review.coverage import classify
from integrated_agent.runtime import Runtime
from discovery.record import digest


class Fixed:
    def __init__(self, h):
        self.h = h

    def ask(self, key, stage, j, q):
        d = dict(
            request=digest(q),
            work=digest(q["input"]),
            context=digest(""),
            run=key,
            stage=stage,
            turn=j,
            contract="mock",
            chars=0,
        )
        p = dict(op="apply", edits=edits(tree(self.h), tree(self.h, True)))
        return dict(
            debit=d,
            shared=False,
            reply=dict(plan=p, input_tokens=50, output_tokens=25, total_tokens=75),
            us=123,
        )


class ReviewTest(unittest.TestCase):
    def test_actual_replay_with_cut_and_changed_answer(self):
        spec = Trial(1, 1, 1, "cdd37e4", False, "independent")
        row = execute(spec, Fixed(spec.h), Runtime())
        self.assertTrue(row["stages"][0]["ready"])
        self.assertEqual(len(list(moments(row))), 1)
        result = one((spec, row))
        self.assertEqual((result["questions"], result["writes"]), (1, 2))
        broken = deepcopy(row)
        broken["stages"][0]["calls"][0]["debit"]["request"] = "changed"
        with self.assertRaises(ValueError):
            one((spec, broken))
        broken = deepcopy(row)
        broken["stages"][0]["tests"][0]["binding"] = "changed"
        with self.assertRaises(ValueError):
            list(moments(broken))

    def test_full_charge_includes_failed_proposals(self):
        a = dict(
            debit={"turn": 0, "contract": "mock"},
            us=150,
            reply=dict(error="length", input_tokens=30, output_tokens=10, total_tokens=40),
        )
        b = dict(debit={"turn": 1, "contract": "mock"}, us=130, reply=dict(error="bridge"))
        inspect_call(a, "mock")
        inspect_call(b, "mock")
        c = cost([a, b])
        self.assertEqual((c["calls"], c["total_tokens"], c["unmetered"]), (2, 40, 1))
        a["reply"]["total_tokens"] = 45
        with self.assertRaises(ValueError):
            inspect_call(a, "mock")

    def test_marker_cannot_synthesize_an_answer_or_close_other_requests(self):
        import json
        from checks.tenth_review.interruption import META, marker

        data = json.loads(META.read_bytes())
        item = data["marker"]
        self.assertEqual(marker(item["debit"]), item)
        self.assertEqual(
            item["reply"], {"error": "interrupted_no_receipt", "origin": "local_gap_marker"}
        )
        self.assertEqual(cost([item])["unmetered"], 1)
        for change in ({"stage": 0}, {"turn": 0}, {"request": "different"}):
            with self.assertRaises(ValueError):
                marker(item["debit"] | change)

    def test_explanations(self):
        for state, args in {
            "false_hold": (True, True, True, True),
            "released_good": (True, False, True, True),
            "caught": (False, True, True, True),
            "out_of_domain": (False, False, False, False),
            "no_authority": (False, False, True, False),
            "missed_probe": (False, False, True, True),
        }.items():
            self.assertEqual(classify(*args), state)

    def test_sign_symmetry_is_clustered(self):
        for vals in ([1, 2, 0, -1], [3, -2, 5, 2, -1], [1] * 6, []):
            self.assertEqual(
                symmetric_tail(vals),
                sum(
                    abs(sum(q * v for q, v in zip(signs, vals))) >= abs(sum(vals))
                    for signs in product((-1, 1), repeat=len(vals))
                )
                / 2 ** len(vals),
            )

    def test_comparison_direction(self):
        rows = []
        for j, (a, b) in enumerate([(1, 1), (0, 1), (0, 0), (1, 0), (1, 0)]):
            for name, ok in [("independent", a), ("other", b)]:
                rows.append(
                    dict(
                        block=j,
                        arm=name,
                        h=str(j // 2),
                        project="x",
                        opening=False,
                        ok=ok,
                        calls=2,
                        total_tokens=100,
                        escaped=0,
                        tools=4,
                        tests=5,
                        wall_us=1200,
                    )
                )
        pair = paired(rows, "other")
        self.assertEqual(pair["wins"], [3, 4])
        self.assertEqual(pair["losses"], [1])
        self.assertEqual(pair["ok"]["delta"], 1)
        self.assertEqual(pair["ok"]["tasks"], {"0": -1, "1": 1, "2": 1})
