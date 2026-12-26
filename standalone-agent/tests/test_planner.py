import unittest

from checks.certificate import check
from decision_agent import Limits, Planner, Problem, Session

from .fixtures import action, example, session, step, task


class Rules(unittest.TestCase):
    def test_deliver_already_supported_without_an_action(self) -> None:
        raw = task(action("not needed"), budget=0)
        raw["initial"] = ["x"]
        d = session(raw).decide(proof=True)
        self.assertEqual((d["choice"], d["minimum"], d["status"]), (None, 0, "deliver"))
        check(raw, d)

    def test_cycle_cannot_be_escaped_by_hoping_for_luck(self) -> None:
        raw = task(action("retry", outcomes=[{"label": "win", "add": ["x"]}, {"label": "again"}]))
        d = session(raw).decide(proof=True)
        self.assertEqual((d["status"], d["minimum"]), ("no_strategy", None))
        self.assertEqual(d["options"]["retry"]["witness"], "again")
        check(raw, d)
        raw["actions"].append(action("reliable", 3))
        d = session(raw).decide(proof=True)
        self.assertEqual(d["choice"], "reliable")
        self.assertEqual(d["feasible"], ["retry", "reliable"])
        self.assertEqual(d["options"]["retry"]["minimum"], 4)
        check(raw, d)

    def test_same_reading_requires_one_common_follow_up(self) -> None:
        # Each world has its own cheap repair, but the shared label conceals which one.
        raw = task(
            action("inspect", outcomes=[{"label": "yes", "cases": ["a"]}, {"label": "maybe"}]),
            action("left", needs_if={"permission-a": ["b"]}),
            action("right", needs_if={"permission-b": ["a"]}),
        )
        d = session(raw).decide(proof=True)
        self.assertEqual(d["status"], "no_strategy")
        self.assertEqual(d["options"]["inspect"]["witness"], "maybe")
        self.assertEqual(d["options"]["inspect"]["outcomes"]["maybe"]["cases"], ["a", "b"])
        check(raw, d)
        raw["actions"][0]["outcomes"][1]["cases"] = ["b"]
        d = session(raw).decide(proof=True)
        self.assertEqual(d["minimum"], 2)
        self.assertEqual(d["feasible"], ["inspect"])
        check(raw, d)

    def test_goals_require_the_same_actual_history(self) -> None:
        raw = task(
            action(
                "produce-a",
                kind="change",
                outcomes=[{"label": "left", "add": ["x"], "remove": ["y"]}],
            ),
            action(
                "produce-b",
                kind="change",
                outcomes=[{"label": "right", "add": ["y"], "remove": ["x"]}],
            ),
        )
        raw["goals"].append({"id": "another", "evidence": [["y"]]})
        d = session(raw).decide(proof=True)
        self.assertEqual(d["status"], "no_strategy")
        check(raw, d)
        # Two commitments can also share a single check.
        raw["actions"].append(action("both", outcomes=[{"label": "both", "add": ["x", "y"]}]))
        self.assertEqual(session(raw).decide()["minimum"], 1)

    def test_budget_and_permission_and_wait_ties(self) -> None:
        raw = task(
            action("wider", permissions=["r", "w"], wait=0),
            action("first", wait=10),
            action("second", wait=4),
            action("forbidden", permissions=["outside"]),
            action("unsupported", sources=["guess"]),
        )
        d = session(raw).decide(proof=True)
        self.assertEqual(d["feasible"], ["wider", "first", "second"])
        self.assertEqual(d["choice"], "second")
        self.assertIn("permissions", d["options"]["forbidden"]["because"])
        check(raw, d)
        raw["actions"][1].pop("wait")
        self.assertEqual(session(raw).decide()["choice"], "first")
        raw["actions"][0]["cost"] = 1
        raw["actions"][1]["cost"] = raw["actions"][2]["cost"] = 2
        self.assertEqual(session(raw).decide()["choice"], "wider")

    def test_wrong_order_destroys_necessary_information(self) -> None:
        raw = task(
            action(
                "read",
                requires=["old"],
                outcomes=[
                    {"label": "a", "cases": ["a"]},
                    {"label": "b", "cases": ["b"]},
                ],
            ),
            action(
                "overwrite",
                kind="change",
                outcomes=[{"label": "ok", "add": ["x"], "remove": ["old"]}],
            ),
        )
        raw["initial"] = ["old"]
        raw["goals"].append({"id": "explain", "identify": True})
        d = session(raw).decide(proof=True)
        self.assertEqual(d["feasible"], ["read"])
        self.assertEqual(d["options"]["overwrite"]["status"], "no_strategy")
        check(raw, d)

    def test_labels_with_identical_successor_are_both_covered(self) -> None:
        raw = task(
            action(
                "one", outcomes=[{"label": "yes", "add": ["x"]}, {"label": "yes too", "add": ["x"]}]
            )
        )
        d = session(raw).decide(proof=True)
        self.assertEqual(d["search"], {"states": 2, "transitions": 2})
        self.assertEqual(d["minimum"], 1)
        check(raw, d)

    def test_large_budget_does_not_unroll_a_loop(self) -> None:
        raw = task(
            action("loop", outcomes=[{"label": "again"}]),
            action("costly", cost=10**12),
            budget=10**12,
        )
        d = session(raw).decide()
        self.assertEqual(d["minimum"], 10**12)
        self.assertEqual(d["feasible"], ["costly"])
        self.assertEqual(d["search"]["states"], 2)

    def test_spending_cap_does_not_claim_proven_failure(self) -> None:
        for cap, expected in [(Limits(states=1), "states"), (Limits(transitions=1), "transitions")]:
            a = Session(Problem.read(example()), cap)
            d = a.decide(proof=True)
            self.assertEqual((d["status"], d["limit"]), ("unknown", expected))
            self.assertIsNone(d["feasible"])
            self.assertNotIn("minimum", d)
            self.assertNotIn("certificate", d)
            with self.assertRaises(ValueError):
                a.begin("no")
            self.assertEqual(a.spent, 0)

    def test_answer_may_be_coarser_than_case_identity(self) -> None:
        raw = example("route")
        a = session(raw)
        d = a.decide(proof=True)
        check(raw, d)
        self.assertEqual(d["options"]["初查"]["witness"], "字迹不清")
        self.assertEqual(d["choice"], "查订单原件")
        step(a, "read", "境内")
        self.assertEqual(a.decide()["goals"]["路线"]["answer"], "境内")
        self.assertEqual(len(a.state.cases), 2)
        step(a, "fill", "已制单")
        step(a, "check", "吻合")
        self.assertEqual((a.decide()["status"], a.available), ("deliver", 1))

    def test_a_new_question_must_split_a_triple_but_no_pair(self) -> None:
        raw = example()
        del raw["actions"][3]["needs_if"]
        a = session(raw)
        need = a.decide(read_cost=1)["observation"]
        self.assertEqual(need["minimal_blockers"], [["合并", "装包", "采集"]])
        self.assertIsNotNone(need["binary_example"])
        too_costly = a.decide(read_cost=3)["observation"]
        self.assertTrue(all(len(g) == 1 for g in too_costly["minimal_blockers"]))
        self.assertIsNone(too_costly["binary_example"])
        self.assertEqual(a.decide(read_cost=5)["observation"]["status"], "unaffordable")

    def test_one_binary_question_cannot_split_a_triangle(self) -> None:
        raw = example()
        del raw["actions"][3]["needs_if"]
        need = session(raw).decide(read_cost=2)["observation"]
        self.assertEqual(len(need["minimal_blockers"]), 3)
        self.assertTrue(all(len(g) == 2 for g in need["minimal_blockers"]))
        self.assertIsNone(need["binary_example"])

    def test_observation_limit_is_separate_from_main_search(self) -> None:
        raw = task(action("do"))
        raw["cases"] = [str(i) for i in range(11)]
        d = session(raw).decide(read_cost=1)
        self.assertEqual(d["choice"], "do")
        self.assertEqual(d["observation"]["status"], "unknown")
        p = Problem.read(task(action("do")))
        need = Planner(p, Limits(states=2)).observation_need(p.start, 4, 1)
        self.assertEqual(need["status"], "unknown")
