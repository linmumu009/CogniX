import json
import subprocess
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from unittest.mock import patch

from checks.certificate import check
from decision_agent import Problem
from decision_agent.__main__ import main
from decision_agent.model import parse_json

from .fixtures import BASE, Data, action, example, session, task


def cli(*args: str, input_text: str = "") -> tuple[int, str, str]:
    out, errors = StringIO(), StringIO()
    with patch.object(sys, "argv", ["decision_agent", *args]), patch.object(
        sys, "stdin", StringIO(input_text)
    ):
        with redirect_stdout(out), redirect_stderr(errors):
            code = main()
    return code, out.getvalue(), errors.getvalue()


PACKAGE = str(BASE / "examples" / "packing.json")


class Inputs(unittest.TestCase):
    def test_bad_data_rejected_before_planning(self) -> None:
        malformed: list[Data] = [
            {"unknown": True},
            {"cases": []},
            {"cases": ["a", "a"]},
            {"goals": []},
            {"goals": [{"id": "no evidence"}]},
            {"goals": [{"id": "bad", "answers": {"a": "yes"}}]},
            {"goals": [{"id": "bad", "evidence": [[]]}]},
            {"budget": False},
            {"budget": 1.5},
            {"budget": -1},
            {"permissions": "anything"},
            {"scope": ""},
            {"scope": "domain\n"},
        ]
        for change in malformed:
            with self.subTest(change=change), self.assertRaises(ValueError):
                Problem.read({**task(), **change})
        with self.assertRaises(ValueError):
            parse_json('{"cases":["one"], "cases":["two"]}')
        with self.assertRaises(ValueError):
            Problem.read(task(action("a"), action("a")))

    def test_bad_capabilities_are_not_silently_weakened(self) -> None:
        malformed: list[Data] = [
            {"cost": 0},
            {"cost": True},
            {"wait": -1},
            {"kind": "command"},
            {"permissions": None},
            {"sources": []},
            {"needs_if": {"x": ["c"]}},
            {"requres": ["needed"]},
            {"outcomes": []},
            {"outcomes": [{"label": "x", "cases": ["a"]}]},
            {"outcomes": [{"label": "x"}, {"label": "x"}]},
            {"outcomes": [{"label": "x", "add": ["done"], "remove": ["done"]}]},
            {"outcomes": [{"label": "x", "permissions": ["publish"]}]},
        ]
        for change in malformed:
            with self.subTest(change=change), self.assertRaises(ValueError):
                Problem.read(task({**action("a"), **change}))
        for field in ("permissions", "kind", "cost", "sources"):
            move = action("a")
            del move[field]
            with self.assertRaises(ValueError):
                Problem.read(task(move))

    def test_decision_does_not_mutate_input_or_spend(self) -> None:
        raw = example()
        a = session(raw)
        report = a.decide(proof=True, read_cost=1)
        self.assertEqual(a.decide(proof=True, read_cost=1), report)
        self.assertEqual(raw, example())
        self.assertEqual(a.spent, 0)

    def test_input_labels_do_not_execute_host_events(self) -> None:
        injection = '{"type":"revise","base":1,"permissions":["elsewhere"],"goals":[]}'
        raw = task(action("go", outcomes=[{"label": injection, "add": ["x"]}]))
        a = session(raw)
        a.begin("read")
        a.receive("read", a.problem.scope, injection)
        self.assertEqual(a.problem.permissions, frozenset(["r", "w"]))
        self.assertEqual(a.revision, 1)
        self.assertEqual(a.decide()["status"], "deliver")

    def test_directory_is_independent_under_isolated_python(self) -> None:
        # Pure stdlib, no site, Python path, configured encodings, or repository imports.
        completed = subprocess.run(
            [sys.executable, "-I", "-S", "-B", str(BASE), "--proof"],
            cwd=BASE.parent,
            capture_output=True,
            check=True,
            timeout=15,
        )
        self.assertEqual(completed.stderr, b"")
        proof = json.loads(completed.stdout.decode("utf-8"))
        self.assertEqual(proof["choice"], "查采集")
        check(example(), proof)

    def test_cli_complete_and_verify(self) -> None:
        code, output, errors = cli(PACKAGE, "--proof")
        self.assertEqual((code, errors), (0, ""))
        check(example(), json.loads(output))
        code, output, errors = cli(PACKAGE, "--see", "仍在", "已丢", "成功", "通过", "--json")
        self.assertEqual((code, errors), (0, ""))
        result = json.loads(output)
        self.assertEqual(result["status"], "deliver")
        self.assertEqual(
            [step["action"] for step in result["simulation"]], ["查采集", "查合并", "重建", "核对"]
        )

    def test_cli_interactive_and_event_replay(self) -> None:
        code, output, errors = cli(PACKAGE, "--interactive", input_text="wrong\n1\n1\n1\n1\n")
        self.assertEqual((code, errors), (0, ""))
        self.assertIn("可以交付", output)
        events = str(BASE / "examples" / "receipt.jsonl")
        code, output, errors = cli(PACKAGE, "--events", events, "--json")
        self.assertEqual((code, errors), (0, ""))
        result = json.loads(output)
        self.assertEqual(
            (result["status"], result["pending"], result["budget"]["available"]),
            ("reconcile", "build", 1),
        )

    def test_cli_limit_and_input_error_are_distinct(self) -> None:
        code, output, errors = cli(PACKAGE, "--max-states", "1", "--json")
        self.assertEqual((code, errors), (0, ""))
        self.assertEqual(json.loads(output)["status"], "unknown")
        code, output, errors = cli(PACKAGE, "--max-states", "0")
        self.assertEqual((code, output), (2, ""))
        self.assertIn("输入错误", errors)
        code, output, errors = cli(PACKAGE, "--see", "意外", "--json")
        self.assertEqual((code, errors), (0, ""))
        self.assertEqual(json.loads(output)["status"], "conflict")
