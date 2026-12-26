"""The twelve design requirements in review §17. Costs come from actual steps."""

import unittest

from checks.oracle import Oracle

from .fixtures import action, both, example, session, step, task


class FirstStage(unittest.TestCase):
    def test_01_only_first_read_wins_and_all_histories_deliver(self) -> None:
        # The environment, alone, knows which row to play.
        for truth, second, readings in [
            ("采集", "补取", ["已丢", "成功"]),
            ("合并", "查合并", ["仍在", "已丢"]),
            ("装包", "查合并", ["仍在", "仍在"]),
        ]:
            with self.subTest(case=truth):
                a = session()
                d = a.decide()
                self.assertEqual((d["minimum"], d["slack"], d["feasible"]), (4, 0, ["查采集"]))
                self.assertEqual(d["options"]["查合并"]["witness"], "已丢")
                self.assertEqual(d["options"]["查合并"]["slack"], -1)
                denied = d["options"]["查合并"]["outcomes"]["已丢"]
                self.assertFalse(denied["can_continue"])
                self.assertIsNone(denied["next"])
                for i, (label, expected) in enumerate(
                    zip(readings + ["成功", "通过"], ["查采集", second, "重建", "核对"], strict=True)
                ):
                    self.assertEqual(a.decide()["choice"], expected)
                    step(a, str(i), label)
                    self.assertEqual(a.available, 3 - i)
                report = a.decide()
                self.assertEqual(report["status"], "deliver")
                self.assertEqual(report["goals"]["首次缺页位置"]["answer"], truth)
                self.assertTrue(report["goals"]["新副本"]["met"])
                self.assertNotIn("旧清单可用", report["facts"])

    def test_02_reverse_tail_costs(self) -> None:
        raw = example()
        raw["actions"][3]["needs_if"]["已补取"] = ["装包"]
        d = session(raw).decide()
        self.assertEqual((d["choice"], d["feasible"], d["minimum"]), ("查合并", ["查合并"], 4))

    def test_03_expensive_middle_is_short_by_one(self) -> None:
        raw = example("missing-signal")
        del raw["actions"][2]
        d = session(raw).decide(read_cost=1)
        self.assertEqual((d["status"], d["minimum"], d["slack"]), ("over_budget", 5, -1))
        self.assertIsNone(d["choice"])
        self.assertEqual(d["feasible"], [])
        need = d["observation"]
        self.assertEqual(need["minimal_blockers"], [["合并", "装包"], ["合并", "采集"]])
        self.assertEqual(need["binary_example"], [["合并"], ["装包", "采集"]])

    def test_04_verified_observation_restores_feasibility(self) -> None:
        raw = example("missing-signal")
        raw["trusted"].extend(raw["actions"][2]["sources"])
        d = session(raw).decide()
        self.assertEqual((d["feasible"], d["minimum"]), (["查冲突凭据"], 4))
        self.assertEqual(d["options"][d["choice"]]["outcomes"]["正常"]["next"], "查采集")

    def test_05_unsupported_prediction_is_not_evidence(self) -> None:
        d = session(example("missing-signal")).decide()
        self.assertEqual((d["status"], d["minimum"]), ("over_budget", 5))
        self.assertIn("unverified", d["options"]["查冲突凭据"]["because"])

    def test_06_waive_explanation(self) -> None:
        raw = example()
        raw["budget"] = 3
        raw["goals"] = raw["goals"][1:]
        a = session(raw)
        self.assertEqual(a.decide()["feasible"], ["补取"])
        for item, label in [("补取", "成功"), ("重建", "成功"), ("核对", "通过")]:
            step(a, item, label, item)
        self.assertEqual(a.decide()["status"], "deliver")
        self.assertEqual(len(a.state.cases), 3)

    def test_07_two_paid_reads_lose_verification(self) -> None:
        raw = example()
        raw["actions"].append(both(2))
        a = session(raw)
        option = a.decide()["options"]["同时查"]
        self.assertEqual((option["witness"], option["slack"]), ("00", -1))
        with self.assertRaises(ValueError):
            a.begin("rejected", "同时查")
        self.assertEqual((a.spent, a.reserved, a.available), (0, 0, 4))

    def test_08_one_charge_makes_the_batch_valid(self) -> None:
        raw = example()
        raw["actions"].append(both(1))
        d = session(raw).decide()
        # One batch also makes *preparing before the read* affordable.
        oracle = Oracle(raw)
        self.assertEqual(oracle.first(oracle.start, 4), ["查采集", "补取", "同时查"])
        self.assertEqual(d["feasible"], oracle.first(oracle.start, 4))
        self.assertEqual(d["options"]["补取"]["outcomes"]["成功"]["next"], "同时查")
        self.assertEqual(d["choice"], "查采集")
        self.assertEqual(d["options"]["同时查"]["minimum"], 4)

    def test_09_wrong_version_costs_one_but_proves_nothing(self) -> None:
        a = session()
        a.begin("one")
        a.receive("one", "manual@16", "已丢")
        self.assertEqual(a.state, a.original.start)
        d = a.decide()
        self.assertEqual((a.available, d["status"], d["slack"]), (3, "over_budget", -1))
        self.assertIsNone(d["choice"])
        self.assertEqual(d["attempts"]["one"]["status"], "wrong_scope")

    def test_10_count_does_not_prove_content_or_links(self) -> None:
        raw = task(
            action("count", outcomes=[{"label": "ok", "add": ["count"]}]),
            action(
                "inspect",
                requires=["count"],
                outcomes=[{"label": "ok", "add": ["content", "links"]}],
            ),
            budget=2,
        )
        raw["initial"] = ["built"]
        raw["goals"] = [{"id": key, "evidence": [[key]]} for key in ["count", "content", "links"]]
        a = session(raw)
        step(a, "one", "ok", "count")
        d = a.decide()
        self.assertEqual(d["choice"], "inspect")
        self.assertEqual([g["met"] for g in d["goals"].values()], [True, False, False])
        step(a, "two", "ok")
        self.assertEqual(a.decide()["status"], "deliver")

    def test_11_duplicate_receipt_is_a_no_op_even_after_next_send(self) -> None:
        a = session()
        step(a, "first", "已丢")
        a.begin("second")
        before = a.decide()
        a.receive("first", a.problem.scope, "已丢")
        self.assertEqual(a.decide(), before)
        self.assertEqual(a.spent, 2)

    def test_12_replace_proposer_while_a_change_is_pending(self) -> None:
        a = session()
        step(a, "first", "已丢")
        a.begin("second")
        before = a.decide()
        a.apply({"type": "proposer", "name": "another"})
        self.assertEqual(a.decide(), {**before, "proposer": "another"})
        self.assertEqual(a.decide()["status"], "reconcile")
        with self.assertRaises(ValueError):
            a.begin("third")
        self.assertEqual((a.available, a.spent), (2, 2))
