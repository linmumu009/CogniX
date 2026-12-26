"""No desktop, key store or network required for these integration tests."""

import json
import subprocess
import unittest
from unittest.mock import patch

from checks.certificate import check
from decision_agent import cognix

from .fixtures import BASE, example, session, step
from .test_interface import cli

INFO = {"provider": "sandbox", "model": "example", "protocol": "openai-responses"}


class Consult(unittest.TestCase):
    def test_opt_in_only_and_one_request_for_interactive_mode(self) -> None:
        with patch.object(cognix, "_exchange", return_value={**INFO, "index": 1}) as ask:
            self.assertEqual(cli("--json")[0], 0)
            ask.assert_not_called()
            code, output, _ = cli("--cognix", "--interactive", input_text="2\n1\n1\n1\n")
            self.assertEqual(code, 0)
            self.assertIn("建议与本地选择一致", output)
            self.assertIn("可以交付", output)
            ask.assert_called_once()

    def test_wrong_proposal_cannot_influence_the_verified_result(self) -> None:
        for index, status in [(1, "agrees"), (2, "rejected"), (4, "rejected"), (0, "abstained")]:
            with self.subTest(index=index), patch.object(
                cognix, "_exchange", return_value={**INFO, "index": index}
            ):
                code, output, _ = cli("--cognix", "--proof")
                self.assertEqual(code, 0)
                d = json.loads(output)
                check(example(), d)
                self.assertEqual(d["cognix"]["status"], status)
                self.assertEqual(d["choice"], "查采集")
                self.assertFalse(d["attempts"])
                self.assertEqual(d["budget"]["spent"], 0)
                if index == 2:
                    self.assertEqual(d["cognix"]["assessment"], "over_budget")
                if index == 4:
                    self.assertEqual(d["cognix"]["assessment"], "blocked")

    def test_feasible_alternative_is_reported_without_replacing_the_local_choice(self) -> None:
        raw = example()
        raw["budget"] = 5
        a = session(raw)
        before = a.decide()
        with patch.object(cognix, "_exchange", return_value={**INFO, "index": 2}):
            proposal = cognix.propose(a.problem, a.state, before, None)
        self.assertEqual(proposal["status"], "alternative")
        self.assertEqual(proposal["choice"], "查合并")
        self.assertEqual(before["choice"], "查采集")
        self.assertEqual(a.decide(), before)

    def test_model_failure_leaves_the_offline_decision_intact(self) -> None:
        with patch.object(cognix, "_exchange", return_value=cognix._failure("http-401")) as ask:
            code, output, _ = cli("--cognix", "--json")
        d = json.loads(output)
        self.assertEqual(code, 3)
        self.assertEqual(d["cognix"]["code"], "http-401")
        self.assertEqual(d["choice"], "查采集")
        self.assertEqual(d["budget"]["available"], 4)
        ask.assert_called_once()

    def test_current_view_has_no_names_history_or_unverified_actions(self) -> None:
        a = session(example("missing-signal"))
        task, names = cognix._snapshot(a.problem, a.state, a.available)
        self.assertNotIn("查冲突凭据", names)
        self.assertEqual(len(task["actions"]), 5)
        a = session()
        step(a, "private-receipt", "仍在")
        a.revise(1, frozenset(["首次缺页位置"]), frozenset(["读取"]))
        task, names = cognix._snapshot(a.problem, a.state, a.available)
        self.assertEqual(task["budget"], 3)
        self.assertEqual(len(task["cases"]), 2)
        self.assertEqual(len(task["goals"]), 1)
        self.assertNotIn("重建", names)
        self.assertNotIn("choice", task)
        self.assertNotIn("private-receipt", json.dumps(task))

        def only_numbers(value: object) -> None:
            if isinstance(value, dict):
                for v in value.values():
                    only_numbers(v)
            elif isinstance(value, list):
                for v in value:
                    only_numbers(v)
            else:
                self.assertIs(type(value), int)

        only_numbers(task)

    def test_pending_delivery_and_limits_skip_the_model(self) -> None:
        events = str(BASE / "examples" / "receipt.jsonl")
        for args in [
            ["--events", events],
            ["--see", "仍在", "已丢", "成功", "通过"],
            ["--max-states", "1"],
            ["--see", "意外"],
        ]:
            with self.subTest(args=args), patch.object(cognix, "_exchange") as ask:
                code, output, _ = cli("--cognix", "--json", *args)
                self.assertEqual(code, 0)
                self.assertEqual(json.loads(output)["cognix"]["status"], "skipped")
                ask.assert_not_called()

    def test_connection_is_explicit_and_failure_does_not_fall_back(self) -> None:
        with patch.object(cognix, "_exchange", return_value=cognix._failure("stale")) as ask:
            code, output, _ = cli("--cognix-info", "--connection", "id", "model", "--json")
        self.assertEqual((code, json.loads(output)["code"]), (3, "stale"))
        ask.assert_called_once_with(["id", "model"])
        for args in [("--connection", "id", "model"), ("--cognix-info", "--cognix")]:
            with self.assertRaises(SystemExit) as rejected:
                cli(*args)
            self.assertEqual(rejected.exception.code, 2)

    def test_bridge_filters_input_and_response(self) -> None:
        a = session()
        task, _ = cognix._snapshot(a.problem, a.state, a.available)
        for value, expected in [(1, 1), (-1, None), (True, None), (1000, None), ("1", None)]:
            with self.subTest(value=value):
                result = {**INFO, "index": value, "tokens": 17, "debug": "private text"}
                data = b"COGNIX_RESULT " + json.dumps(result).encode() + b"\n"
                with patch.dict("os.environ", {"PRIVATE_KEY_TEST": "sensitive"}), patch.object(
                    cognix, "_runtime", return_value=BASE / "__main__.py"
                ), patch(
                    "subprocess.run", return_value=subprocess.CompletedProcess([], 0, data)
                ) as run:
                    reply = cognix._exchange(None, task)
                self.assertEqual(reply.get("index"), expected)
                self.assertNotIn("private text", str(reply))
                env = run.call_args.kwargs["env"]
                self.assertNotIn("PRIVATE_KEY_TEST", env)
                self.assertNotIn("manual@", env["COGNIX_DECISION_REQUEST"])
                self.assertEqual(json.loads(env["COGNIX_DECISION_REQUEST"])["task"], task)

    def test_invalid_bridge_messages_and_timeouts_fail_closed(self) -> None:
        with patch.object(cognix, "_runtime", return_value=BASE / "__main__.py"):
            for data in [
                b"noise",
                b"COGNIX_RESULT {}\nCOGNIX_RESULT {}",
                b'COGNIX_RESULT {"error":"unsafe content"}',
            ]:
                with patch("subprocess.run", return_value=subprocess.CompletedProcess([], 0, data)):
                    reply = cognix.inspect_connection(None)
                self.assertEqual(reply["code"], "bridge")
                self.assertNotIn("unsafe content", str(reply))
            with patch("subprocess.run", side_effect=subprocess.TimeoutExpired("cmd", 55)) as run:
                self.assertEqual(cognix.inspect_connection(None)["code"], "timeout")
                run.assert_called_once()
            with patch("subprocess.run") as run:
                self.assertEqual(cognix._exchange(None, {"facts": [1] * 20000})["code"], "input")
                run.assert_not_called()
