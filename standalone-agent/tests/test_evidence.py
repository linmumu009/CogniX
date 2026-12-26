import unittest

from checks.certificate import check

from .fixtures import action, session, step, task


class Evidence(unittest.TestCase):
    def test_four_evidence_states(self) -> None:
        raw = task()
        raw["goals"][0]["against"] = [["revision", "counterexample"]]
        for facts, expected in [
            ([], "unknown"),
            (["x"], "supported"),
            (["counterexample"], "unknown"),
            (["revision", "counterexample"], "refuted"),
            (["x", "revision", "counterexample"], "disputed"),
        ]:
            with self.subTest(facts=facts):
                raw["initial"] = facts
                d = session(raw).decide(proof=True)
                check(raw, d)
                self.assertEqual(d["goals"]["ready"]["judgment"], expected)
                self.assertEqual(d["status"] == "deliver", expected == "supported")

    def test_a_contradictory_result_can_require_more_work(self) -> None:
        # Checking the second obligation may disprove the first one.
        raw = task(
            action(
                "inspect",
                outcomes=[
                    {"label": "clean", "add": ["inspected"]},
                    {"label": "broken", "add": ["inspected", "error"]},
                ],
            ),
            action(
                "repair",
                kind="change",
                requires=["error"],
                outcomes=[{"label": "resolved", "remove": ["error"], "add": ["x"]}],
            ),
            budget=2,
        )
        raw["initial"] = ["x"]
        raw["goals"][0]["against"] = [["error"]]
        raw["goals"].append({"id": "inspection", "evidence": [["inspected"]]})
        a = session(raw)
        d = a.decide(proof=True)
        check(raw, d)
        self.assertEqual((d["choice"], d["minimum"]), ("inspect", 2))
        a.begin("read")
        self.assertEqual(a.decide()["goals"]["ready"]["judgment"], "pending")
        a.receive("read", "sample@1", "broken")
        d = a.decide()
        self.assertEqual((d["goals"]["ready"]["judgment"], d["choice"]), ("disputed", "repair"))
        step(a, "actual", "resolved")
        self.assertEqual(a.decide()["status"], "deliver")

    def test_pending_change_can_destroy_only_one_of_two_proofs(self) -> None:
        raw = task(
            action(
                "swap",
                kind="change",
                unless=["new"],
                outcomes=[{"label": "ok", "remove": ["x"], "add": ["new"]}],
            ),
            action("recheck", requires=["new"]),
        )
        raw["initial"] = ["x", "retained"]
        raw["goals"].extend(
            [
                {"id": "extra", "evidence": [["new"]]},
                {"id": "independent", "evidence": [["x"], ["retained"]]},
            ]
        )
        a = session(raw)
        a.begin("write")
        d = a.decide()
        self.assertIsNone(d["goals"]["ready"]["met"])
        self.assertTrue(d["goals"]["independent"]["met"])
        self.assertEqual(d["goals"]["ready"]["at_risk"], "write")
        a.no_effect("write")
        d = a.decide()
        self.assertTrue(d["goals"]["ready"]["met"])
        a.no_effect("write")
        self.assertEqual(d, a.decide())

    def test_withdrawing_a_source_does_not_restore_removed_proof(self) -> None:
        raw = task(
            action(
                "clear",
                kind="change",
                unless=["new"],
                outcomes=[{"label": "ok", "add": ["new"], "remove": ["x"]}],
            ),
            action("refresh", requires=["new"], sources=["fresh"]),
        )
        raw["initial"] = ["x"]
        raw["trusted"].append("fresh")
        raw["goals"].append({"id": "new", "evidence": [["new"]]})
        a = session(raw)
        step(a, "1", "ok", "clear")
        step(a, "2", "ok", "refresh")
        self.assertEqual(a.decide()["supports"]["x"], ["2"])
        a.withdraw("fresh")
        d = a.decide()
        self.assertNotIn("x", d["facts"])
        self.assertFalse(d["goals"]["ready"]["met"])
        self.assertEqual(d["status"], "no_strategy")

    def test_final_receipt_and_no_effect_are_incompatible_in_both_orders(self) -> None:
        for absent_first in (False, True):
            a = session(task(action("send", kind="change")))
            a.begin("id")
            if absent_first:
                a.no_effect("id")
            a.receive("id", "sample@1", "ok")
            if not absent_first:
                a.no_effect("id")
            self.assertEqual(a.decide()["status"], "conflict")
            self.assertEqual(a.spent, 1)
