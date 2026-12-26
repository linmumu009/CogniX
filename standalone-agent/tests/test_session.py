import unittest

from decision_agent.__main__ import replay

from .fixtures import BASE, action, example, session, step, task


class Control(unittest.TestCase):
    def test_reserve_release_dispatch_and_confirm_boundary(self) -> None:
        a = session()
        self.assertEqual(a.reserve("a"), "查采集")
        self.assertEqual((a.spent, a.reserved, a.available), (0, 1, 3))
        self.assertEqual(a.decide()["status"], "reserved")
        with self.assertRaises(ValueError):
            a.begin("b")
        a.release("a")
        self.assertEqual((a.available, a.spent), (4, 0))
        with self.assertRaises(ValueError):
            a.dispatch("a")
        with self.assertRaises(ValueError):
            a.begin("a")  # reused attempt
        a.begin("b")
        self.assertEqual((a.spent, a.reserved, a.available), (1, 0, 3))
        self.assertEqual(a.decide()["status"], "reconcile")
        with self.assertRaises(ValueError):
            a.release("b")
        with self.assertRaises(ValueError):
            a.dispatch("b")
        a.receive("b", "manual@17", "已丢")
        self.assertEqual(a.decide()["choice"], "补取")

    def test_revocation_cancels_only_the_reservation(self) -> None:
        a = session()
        a.reserve("read")
        a.apply({"type": "revise", "base": 1, "goals": ["首次缺页位置"], "permissions": ["读取"]})
        self.assertEqual(a.available, 4)
        self.assertEqual(a.decide()["attempts"]["read"]["status"], "released")
        self.assertEqual(a.decide()["minimum"], 2)
        with self.assertRaises(ValueError):
            a.dispatch("read")
        self.assertEqual(a.spent, 0)
        before = a.decide()
        for event in [
            {"type": "revise", "base": 1, "goals": ["新副本"], "permissions": []},
            {"type": "revise", "base": 2, "goals": [], "permissions": ["发布"]},
            {"type": "revise", "base": 2, "goals": ["新目标"], "permissions": []},
            {"type": "proposer", "name": "fake", "permissions": ["发布"]},
        ]:
            with self.assertRaises(ValueError):
                a.apply(event)
            self.assertEqual(a.decide(), before)

    def test_waiver_keeps_consumption_and_previous_result(self) -> None:
        a = session()
        step(a, "check", "仍在")
        a.revise(1, frozenset(["新副本"]), a.problem.permissions)
        d = a.decide()
        self.assertEqual((d["minimum"], d["choice"], a.available), (2, "重建", 3))
        self.assertEqual(d["cases"], ["合并", "装包"])
        step(a, "copy", "成功")
        a.revise(2, frozenset(["首次缺页位置", "新副本"]), a.problem.permissions)
        self.assertEqual(a.decide()["status"], "no_strategy")
        self.assertEqual(a.available, 2)
        self.assertNotIn("旧清单可用", a.state.facts)

    def test_unresolved_change_survives_cancellation_and_proposer_switch(self) -> None:
        a = session()
        step(a, "a", "仍在")
        step(a, "b", "已丢")
        a.begin("c")
        a.revise(1, frozenset(["首次缺页位置"]), frozenset(["读取"]))
        a.apply({"type": "proposer", "name": "replacement"})
        a.receive("c", "manual@16", "成功")
        d = a.decide()
        self.assertEqual((d["pending"], d["status"], a.spent), ("c", "reconcile", 3))
        self.assertTrue(d["goals"]["首次缺页位置"]["met"])
        self.assertNotIn("已生成", a.state.facts)
        self.assertEqual(d["attempts"]["c"]["foreign"], [["manual@16", "成功"]])
        a.receive("c", "manual@16", "成功")
        self.assertEqual(d, a.decide())
        with self.assertRaises(ValueError):
            a.begin("dup")
        a.receive("c", "manual@17", "成功")
        d = a.decide()
        self.assertEqual((d["status"], d["revision"], a.spent), ("deliver", 2, 3))
        self.assertEqual(d["attempts"]["c"]["revision"], 1)
        self.assertIn("已生成", a.state.facts)
        self.assertNotIn("写副本", d["permissions"])
        a.receive("c", "manual@16", "成功")
        self.assertEqual(d, a.decide())

    def test_repeated_withdrawal_cannot_cancel_a_new_independent_reservation(self) -> None:
        raw = task(action("valid", sources=["available"]))
        raw["trusted"].append("available")
        a = session(raw)
        a.withdraw("s")
        a.reserve("new")
        before = a.decide()
        a.withdraw("s")
        self.assertEqual(a.decide(), before)
        a.dispatch("new")
        a.receive("new", a.problem.scope, "ok")
        self.assertEqual(a.decide()["status"], "deliver")

    def test_no_effect_proof_permits_new_attempt_but_no_refund(self) -> None:
        a = session(task(action("make", kind="change"), budget=2))
        a.begin("initial")
        with self.assertRaises(ValueError):
            a.begin("not-yet")
        a.no_effect("initial")
        self.assertEqual(a.decide()["choice"], "make")
        self.assertEqual(a.available, 1)
        step(a, "retry", "ok")
        self.assertEqual(a.decide()["status"], "deliver")
        self.assertEqual(a.spent, 2)
        a.receive("initial", a.problem.scope, "ok")
        self.assertEqual(a.decide()["status"], "conflict")

    def test_impossible_reading_is_not_vacuous_success(self) -> None:
        a = session()
        a.begin("dispatch")
        a.receive("dispatch", "manual@17", "a new command")
        d = a.decide()
        self.assertEqual((d["status"], d["choice"], a.spent), ("conflict", None, 1))
        self.assertIsNone(d["goals"]["新副本"]["met"])
        self.assertEqual(d["permissions"], ["写副本", "读取"])
        self.assertNotIn("a new command", d["facts"])

    def test_incompatible_final_results_reopen_delivered_judgment(self) -> None:
        raw = task(
            action(
                "read", outcomes=[{"label": "seen", "add": ["x"]}, {"label": "seen2", "add": ["x"]}]
            )
        )
        a = session(raw)
        step(a, "id", "seen")
        self.assertEqual(a.decide()["status"], "deliver")
        a.receive("id", a.problem.scope, "seen2")
        self.assertEqual(a.decide()["status"], "conflict")
        self.assertEqual(a.spent, 1)
        with self.assertRaises(ValueError):
            a.receive("not-real", a.problem.scope, "seen")

    def test_loss_of_read_support_widens_candidates_and_cancels_stale_work(self) -> None:
        a = session()
        step(a, "check", "已丢")
        a.reserve("plan")
        a.withdraw("构建记录")
        d = a.decide()
        self.assertEqual((len(d["cases"]), a.spent, a.reserved), (3, 1, 0))
        self.assertEqual(d["status"], "no_strategy")
        self.assertFalse(d["goals"]["首次缺页位置"]["met"])
        with self.assertRaises(ValueError):
            a.dispatch("plan")

    def test_support_can_be_shared_or_independent(self) -> None:
        raw = task(
            action(
                "count",
                sources=["check1", "input"],
                outcomes=[{"label": "ok", "add": ["x", "count"]}],
            ),
            action(
                "audit",
                sources=["check2", "input"],
                requires=["count"],
                outcomes=[{"label": "ok", "add": ["x", "content"]}],
            ),
        )
        raw["trusted"] = ["check1", "check2", "input"]
        raw["goals"].append({"id": "content", "evidence": [["content"]]})
        a = session(raw)
        step(a, "1", "ok")
        step(a, "2", "ok")
        self.assertEqual(a.decide()["supports"]["x"], ["1", "2"])
        a.withdraw("check1")
        d = a.decide()
        self.assertEqual((d["status"], d["supports"]["x"]), ("deliver", ["2"]))
        a.withdraw("input")
        d = a.decide()
        self.assertEqual((d["status"], a.spent), ("no_strategy", 2))
        self.assertNotIn("x", d["facts"])
        self.assertEqual(d["attempts"]["1"]["status"], "confirmed")

    def test_accepted_change_is_not_undone_by_revoking_source(self) -> None:
        raw = task(
            action(
                "make",
                kind="change",
                outcomes=[{"label": "done", "add": ["x"], "remove": ["original"]}],
            )
        )
        raw["initial"] = ["original"]
        a = session(raw)
        step(a, "write", "done")
        a.withdraw("s")
        self.assertEqual(a.decide()["status"], "conflict")
        self.assertNotIn("original", a.state.facts)
        self.assertEqual(a.spent, 1)

    def test_last_credit_goes_to_status_after_revocation_and_late_acceptance(self) -> None:
        for receipt, truth in [("已执行", "撤销生效前已写入"), ("未执行", "已确认未写入")]:
            a = session(example("review"))
            replay(a, BASE / "examples" / "review.jsonl")
            d = a.decide()
            self.assertEqual((a.spent, a.available), (5, 1))
            self.assertNotIn("初查通过", d["facts"])
            self.assertTrue(d["goals"]["确认内容"]["met"])
            self.assertFalse(d["goals"]["查明结果"]["met"])
            self.assertNotIn("提交一次", d["permissions"])
            self.assertEqual(d["feasible"], ["凭单查结果"])
            step(a, "sixth", receipt, "凭单查结果")
            d = a.decide()
            self.assertEqual(a.available, 0)
            self.assertEqual(d["goals"]["查明结果"]["answer"], truth)
            self.assertEqual(d["status"], "deliver")

    def test_all_requirements_withdrawn_ends_without_discretionary_actions(self) -> None:
        a = session()
        a.revise(1, frozenset(), frozenset())
        self.assertEqual(a.decide()["status"], "deliver")
        self.assertEqual(a.decide()["goals"], {})
        self.assertEqual(a.spent, 0)
