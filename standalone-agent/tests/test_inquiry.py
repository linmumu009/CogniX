"""The public CLI, refusal conditions, counterfactuals and each response branch."""

from __future__ import annotations

import io
import json
import shutil
import subprocess
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from itertools import product
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from decision_agent import Limits
from inquiry import inquire, replay
from inquiry.__main__ import EXAMPLES, main
from inquiry.agent import Inquiry
from inquiry.memory import retain
from inquiry.probe import probe

from checks.inquiry.assess import check_step, screen_trial
from checks.inquiry.cases import erasures, probes, switches
from checks.inquiry.oracle import Reference, verify_memory, verify_review
from checks.inquiry.transfer import verify_transfer


def example(which: str = "columns") -> dict:
    return json.loads((EXAMPLES / (which + ".json")).read_text(encoding="utf8"))


def records(choices: list[str], xs: list[str]) -> dict:
    return {
        "task": "review",
        "scope": "x",
        "fields": ["a", "b"],
        "focus": [],
        "actions": list("ABC"),
        "policy": {"": "A"},
        "records": [
            {"id": str(i), "x": x, "ok": list(a)}
            for i, (x, a) in enumerate(zip(xs, choices, strict=True))
        ],
    }


def memory(task: dict, lost: int) -> dict:
    return {
        k: v
        for k, v in dict(task, task="retain", lost=lost).items()
        if k not in ("focus", "policy")
    }


class Review(unittest.TestCase):
    def test_all_four_sources(self) -> None:
        task = example("review")
        report = inquire(task)
        self.assertEqual(report["errors"], [5, 3, 2, 1])
        verify_review(task, report)

    def test_no_new_question_if_all_can_use_current_action(self) -> None:
        task = records(["AB", "AC", "A"], ["11", "11", "10"])
        self.assertEqual(inquire(task)["questions"], [])

    def test_distinguish_wrong_decision_from_lost_information(self) -> None:
        task = records(["B", "B"], ["11", "00"])
        self.assertEqual(inquire(task)["questions"][0]["kind"], "rule")
        task["records"][0]["ok"] = ["A"]
        self.assertEqual(inquire(task)["questions"][0]["kind"], "representation")

    def test_complementary_features(self) -> None:
        task = records(["A", "B", "B", "A"], ["00", "01", "10", "11"])
        self.assertEqual(inquire(task)["questions"][0]["add"], ["a", "b"])

    def test_pairwise_compatibility_is_not_a_joint_solution(self) -> None:
        task = records(["AB", "BC", "AC", "ABC"], ["00"] * 4)
        out = inquire(task)
        verify_review(task, out)
        self.assertEqual(out["questions"][0]["records"], ["0", "1", "2"])

    def test_missing_label_does_not_mean_nothing_works(self) -> None:
        task = records([""], ["11"])
        self.assertEqual(inquire(task)["questions"][0]["kind"], "capability")
        del task["records"][0]["ok"]
        for mode in [task, memory(task, 2)]:
            self.assertEqual(inquire(mode)["status"], "unknown")

    def test_independent_no_feedback_records(self) -> None:
        task = example("review")
        task["records"][3]["ok"] = None
        self.assertNotIn("gaps", inquire(task))

    def test_archived_proposals(self) -> None:
        reports = verify_transfer()
        self.assertEqual(reports["priority"]["questions"], [])
        self.assertEqual(reports["no_pending"]["questions"][0]["add"], ["有未决操作"])
        self.assertEqual(reports["no_expiry"]["questions"][0]["add"], ["计数依据失效", "逐页依据失效"])


class Contrast(unittest.TestCase):
    def test_question_generated_from_the_agents_own_misclassification(self) -> None:
        task = example("contrast")
        old = inquire(task)
        self.assertEqual(old["question"]["input"], "11100")
        self.assertEqual(old["minimum"], 2)
        result = inquire(task, [0, 1])
        self.assertEqual(result["withdrawn"]["add"], ["含空行"])
        self.assertEqual(result["contrast"]["different"], ["含目录"])
        self.assertEqual(result["contrast"]["pair"], ["11100", "11110"])
        self.assertEqual(result["spent"], 2)
        self.assertEqual(result["status"], "localized")

    def test_all_replies_retain_a_real_local_witness(self) -> None:
        task = example("contrast")
        for seq in product((0, 1), repeat=2):
            out = inquire(task, seq)
            known = {"10000": 0, "11111": 1}
            for event in out["history"]:
                q = event["before"]["question"]
                self.assertNotIn(q["input"], known)
                self.assertEqual(q["input"][0], "1")
                known[q["input"]] = event["reply"]
            x, y = out["contrast"]["pair"]
            self.assertNotEqual(known[x], known[y])
            self.assertEqual(sum(a != b for a, b in zip(x, y)), 1)

    def test_budget_and_unavailable_intervention(self) -> None:
        task = example("contrast")
        short = inquire(dict(task, budget=1))
        self.assertEqual((short["status"], short["short"], short["spent"]), ("over_budget", 1, 0))
        self.assertEqual(inquire(dict(task, vary=["含目录"]))["status"], "blocked")
        self.assertNotIn("question", inquire(dict(task, vary=[])))

    def test_no_assumed_determinism(self) -> None:
        task = example("contrast")
        task["records"] += [
            {"id": "1", "x": "10000", "ok": ["需要修复"]},
            {"id": "2", "x": "10000", "ok": ["保留原结果"]},
        ]
        self.assertEqual(inquire(task)["status"], "conflict")
        self.assertEqual(
            inquire(dict(task, actions=task["actions"] + ["other"]))["status"], "unknown"
        )

    def test_larger_distance_uses_only_logarithmic_reads(self) -> None:
        cols = list("abcdefghijk")
        task = {
            "task": "review",
            "scope": "wide",
            "fields": cols,
            "focus": [],
            "actions": ["N", "Y"],
            "policy": {"": "N"},
            "vary": cols,
            "budget": 4,
            "records": [
                {"id": "a", "x": "0" * 11, "ok": ["N"]},
                {"id": "b", "x": "1" * 11, "ok": ["Y"]},
            ],
        }
        for pos in range(11):
            s = Inquiry(task)
            while (out := s.decide())["status"] == "ask":
                q = out["question"]
                s.receive({"ticket": q["ticket"], "value": int(q["input"][pos])})
            self.assertEqual(out["contrast"]["different"], [cols[pos]])
            self.assertLessEqual(out["spent"], 4)


class Retention(unittest.TestCase):
    def test_equivalent_complements(self) -> None:
        for task in erasures(7):
            verify_memory(task, inquire(task))

    def test_no_access_to_ids_in_memory(self) -> None:
        t = memory(records(["A", "B"], ["00", "00"]), 0)
        self.assertEqual(inquire(t)["status"], "impossible")
        self.assertEqual(inquire(t)["research"]["kind"], "observation")
        empty = memory(records([""], ["00"]), 1)
        self.assertEqual(inquire(empty)["research"]["kind"], "capability")
        more = memory(records(["A", "B", "C"], ["00", "01", "10"]), 2)
        self.assertEqual(inquire(more)["research"]["kind"], "storage")

    def test_minimal_conflict_of_three(self) -> None:
        t = memory(records(["AB", "AC", "BC"], ["00", "01", "10"]), 2)
        report = inquire(t)
        self.assertEqual(report["status"], "split")
        self.assertEqual(len(report["conflicts"][0]["records"]), 3)
        verify_memory(t, report)

    def test_search_cut_is_not_impossibility(self) -> None:
        t = example("remember")
        out = retain(t, limit=1)
        self.assertEqual(out["status"], "unknown")
        self.assertNotIn("question", out)

    def test_no_bit_when_action_shared(self) -> None:
        self.assertEqual(
            inquire(memory(records(["AB", "AC"], ["00", "10"]), 2))["status"], "enough"
        )


class Questions(unittest.TestCase):
    def test_successful_old_rule_is_challenged_before_contrary_evidence(self) -> None:
        t = example()
        out = inquire(t)
        self.assertEqual((out["single"], out["expanded"]), (1, 2))
        self.assertEqual(out["question"]["input"], "001")
        self.assertEqual(out["question"]["separating"], ["001"])
        for bit in [0, 1]:
            final = inquire(t, [bit])
            self.assertEqual(final["history"][0]["before"]["question"], out["question"])
            self.assertEqual(final["single"], bit)
            self.assertEqual(final["answer"]["001"], bit)
            self.assertEqual(final["answer"]["110"], 0)
            self.assertEqual(final["spent"], 1)
            self.assertEqual("refutation" in final, not bit)

    def test_uncertainty_can_be_irrelevant(self) -> None:
        t = dict(example(), targets=["110"], budget=0)
        self.assertEqual(inquire(t)["answer"], {"110": 0})
        self.assertEqual(inquire(t)["spent"], 0)

    def test_counterexample_to_the_whole_hypothesis_class(self) -> None:
        t = example()
        t["seen"]["110"] = 1
        out = inquire(t)
        self.assertEqual(out["status"], "conflict")
        self.assertNotIn("answer", out)
        self.assertIn("110", out["research"]["records"])

    def test_open_world_honors_no_extrapolation(self) -> None:
        t = dict(example(), premise="open")
        self.assertEqual(inquire(t)["short"], 1)
        enough = dict(t, budget=2)
        self.assertEqual(inquire(enough, [1, 1])["answer"]["110"], 1)
        self.assertEqual(inquire(dict(enough, blocked=["110"]))["status"], "blocked")
        self.assertEqual(inquire(dict(t, targets=["110"]))["question"]["input"], "110")

    def test_no_charge_for_prohibited_or_over_budget(self) -> None:
        for t, why in [
            (dict(example(), blocked=["001"]), "blocked"),
            (dict(example(), prices={"001": 3}), "over_budget"),
        ]:
            report = inquire(t)
            self.assertEqual((report["status"], report["spent"]), (why, 0))
            self.assertNotIn("question", report)
            with self.assertRaises(ValueError):
                inquire(t, [1])

    def test_do_not_issue_a_receipt_on_expired_or_substituted_evidence(self) -> None:
        t = example()
        s = Inquiry(t)
        receipt = {"ticket": s.decide()["question"]["ticket"], "value": 1}
        self.assertEqual(replay(t, [receipt]), inquire(t, [1]))
        for changed in [
            dict(t, scope="new"),
            dict(t, prices={"001": 2}, budget=3),
            dict(t, budget=2),
            dict(t, blocked=["001"]),
            dict(t, targets=["001"]),
        ]:
            with self.assertRaises(ValueError):
                replay(changed, [receipt])
        for bad in [
            dict(receipt, value=True),
            dict(receipt, value=2),
            dict(receipt, value="1"),
            dict(receipt, hidden=0),
        ]:
            with self.assertRaises(ValueError):
                s.receive(bad)
        self.assertEqual(s.decide()["spent"], 0)
        s.receive(receipt)
        with self.assertRaises(ValueError):
            s.receive(receipt)
        self.assertEqual(s.decide()["spent"], 1)

    def test_source_and_issued_question_are_not_mutable_via_public_methods(self) -> None:
        t = example()
        s = Inquiry(t)
        orig = s.decide()
        t["seen"]["001"] = 1
        forged = s.decide()
        forged["question"]["cost"] = 0
        self.assertEqual(s.decide(), orig)

    def test_solver_cut_does_not_justify_claim(self) -> None:
        t = example()
        self.assertEqual(probe(t, t["seen"], 1, limits=Limits(states=1))["status"], "unknown")
        many = dict(t, fields=list("abcde"), seen={})
        self.assertEqual(inquire(many)["reason"], "candidates")
        first = inquire(many)["research"]["separating"][0]
        out = inquire(dict(many, blocked=[first]))
        self.assertNotIn("question", out)
        self.assertNotIn("answer", out)
        self.assertEqual(out["status"], "unknown")
        self.assertNotIn(first, out["research"]["permitted"])
        self.assertTrue(out["research"]["permitted"])

    def test_independent_cost_and_corrupt_prediction(self) -> None:
        for kind, task, _ in probes(42):
            if kind == "identify":
                ref = Reference(task)
                out = inquire(task)
                check_step(task, ref, out, task["seen"], 0)
                self.assertEqual(out["status"], "ask")
                out["question"]["branches"]["0"]["remaining_cost"] += 1
                with self.assertRaises(AssertionError):
                    check_step(task, ref, out, task["seen"], 0)
                break

    def test_invalid_cards_fail_closed(self) -> None:
        for patch_ in (
            {"truth": "local"},
            {"budget": True},
            {"seen": {"000": 0.0}},
            {"targets": []},
            {"fields": ["A", "B", "B"]},
            {"seen": {"1011": 1}},
            {"prices": {"000": 0}},
            {"blocked": ["0"]},
            {"premise": "assume-anything"},
        ):
            with self.subTest(patch_=patch_), self.assertRaises(ValueError):
                inquire(dict(example(), **patch_))


class Screen(unittest.TestCase):
    def test_unknown_variables_no_revealed_pair(self) -> None:
        for t in switches(31, 37):
            screen_trial(*t)

    def test_all_small_input_pairs_and_truth_tables(self) -> None:
        for width in range(2, 7):
            t = {
                "task": "screen",
                "scope": "small",
                "size": width,
                "seen": {},
                "budget": 44,
                "premise": "at-most-two",
            }
            for i in range(width):
                for j in range(i):
                    for table in product("01", repeat=4):
                        screen_trial(t, i, j, "".join(table))

    def test_unseen_interaction_after_success(self) -> None:
        t = {
            "task": "screen",
            "scope": "plant",
            "size": 3,
            "seen": {},
            "budget": 7,
            "premise": "open",
        }
        insufficient = inquire(dict(t, budget=6), [0] * 6)
        self.assertNotIn("answer", insufficient)
        self.assertEqual(insufficient["status"], "unknown")
        proposal = inquire(t, [0] * 6)
        self.assertEqual(proposal["question"]["input"], "001")
        self.assertEqual(proposal["question"]["prediction"], 0)
        contradicted = inquire(t, [0] * 6 + [1])
        self.assertEqual(contradicted["status"], "conflict")
        self.assertNotIn("answer", contradicted)


class Interface(unittest.TestCase):
    def test_standalone_without_desktop_network_or_evaluator(self) -> None:
        source = EXAMPLES.parents[1]
        with TemporaryDirectory() as folder:
            checkout = Path(folder) / "offline"
            checkout.mkdir()
            shutil.copyfile(source / "__main__.py", checkout / "__main__.py")
            for name in ("decision_agent", "inquiry"):
                (checkout / name).mkdir()
                for path in (source / name).glob("*.py"):
                    shutil.copyfile(path, checkout / name / path.name)
            # In an isolated interpreter, also fail if a socket or client is opened.
            audit = (
                "import sys,runpy\n"
                "def guard(event, args):\n"
                "    if event.startswith(('socket.', 'subprocess.')): raise RuntimeError(event)\n"
                "sys.addaudithook(guard)\n"
                "sys.argv=sys.argv[1:]\n"
                "runpy.run_path(sys.argv[0],run_name='__main__')"
            )
            for case, values in (("columns", [0]), ("contrast", [0, 1])):
                data = example(case)
                cli = subprocess.run(
                    [
                        sys.executable,
                        "-I",
                        "-B",
                        "-S",
                        "-c",
                        audit,
                        str(checkout),
                        "inquire",
                        "-",
                        "--json",
                        "--see",
                        *map(str, values),
                    ],
                    cwd=folder,
                    input=json.dumps(data, ensure_ascii=False),
                    encoding="utf8",
                    capture_output=True,
                    timeout=15,
                    check=True,
                )
                self.assertEqual(json.loads(cli.stdout), inquire(data, values))

    def test_utf8_and_no_ambiguous_fields(self) -> None:
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(main(["--see", "0"]), 0)
        self.assertIn("不能同时解释", output.getvalue())
        with patch.object(sys, "stdin", io.StringIO('{"scope":"v1","scope":"v2"}')):
            with redirect_stderr(io.StringIO()):
                self.assertEqual(main(["-"]), 2)

    def test_json_is_replayable(self) -> None:
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(main(["--json", "--see", "1"]), 0)
        snap = json.loads(output.getvalue())
        self.assertEqual(
            snap,
            replay(
                example(),
                [
                    {"ticket": e["before"]["question"]["ticket"], "value": e["reply"]}
                    for e in snap["history"]
                ],
            ),
        )
