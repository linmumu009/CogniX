"""Offline regression checks for the controlled engineering comparison."""

from __future__ import annotations

from collections import Counter
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch as mock

from checks.engineering.analysis import compare, flips
from checks.engineering.audit import basic, score
from checks.engineering.design import Trial, begin, execute, schedule, scopes
from checks.engineering.origins import snapshot
from checks.engineering.preflight import edits, Reference
from checks.engineering.witness import witness
from discovery.record import digest
from engineering.agent import decide
from engineering.bridge import Book, question, safe
from engineering.runner import Data, ROOT, run_tests
from engineering.stage import CLIENTS
from engineering.workspace import Workspace, patch, view

CONTRACT = {"connection": {"route": "fake"}, "call_cap": 8, "token_stop": 888}
GUEST = (ROOT / "node_modules/quickjs-emscripten").is_dir()


class Stub:
    def __init__(self, spec: Trial, folder: Path, broken: bool = False):
        self.spec = spec
        self.ref = Reference(spec)
        self.book = Book(folder, CONTRACT, 8)
        self.broken = broken

    def ask(self, run: str, stage: int, index: int, q: Data) -> Data:
        ans = self.ref.ask(run, stage, index, q)["reply"]
        if self.broken and ans["plan"]["op"] == "apply":
            files = witness("quiz")
            files["quiz-model.js"] += "module.exports.maxOption=0;\n"
            ans["plan"]["edits"] = edits(snapshot("quiz"), files)
        with mock("engineering.bridge.send", return_value={**ans, "total_tokens": 5}):
            return self.book.ask(run, stage, index, q)


class ProtocolTests(unittest.TestCase):
    def test_complete_matched_blocks(self) -> None:
        trials = schedule()
        self.assertEqual(len(trials), 168)
        self.assertEqual(len({t.key for t in trials}), 168)
        self.assertEqual(sum(len(scopes(t.name)) for t in trials), 224)
        for n in range(1, 37):
            block = [s for s in trials if s.block == n]
            self.assertEqual(
                {s.arm for s in block}, set(CLIENTS) | ({"plain"} if n < 25 else set())
            )
            self.assertEqual(len({(s.name, s.inline, s.calls, s.cut) for s in block}), 1)
        for arm in CLIENTS:
            items = [s for s in trials if s.arm == arm]
            self.assertEqual(set(Counter(s.name for s in items).values()), {3})
            self.assertEqual(sum(s.inline for s in items), 18)
            self.assertEqual(len({(s.name, s.inline) for s in items if not s.repeat}), 24)

    def test_patch_grammar_and_stale_ranges(self) -> None:
        files = {"one.js": "A\nB\nC\n"}
        a = {"file": 1, "from": 2, "to": 2, "text": "X"}
        b = {**a, "from": 3, "to": 2, "text": "Y"}
        self.assertEqual(patch(files, [a, b]), {"one.js": "A\nX\nY\nC\n"})
        for invalid in (
            [],
            [a, a],
            [{**a, "from": False}],
            [{**a, "file": True}],
            [{**a, "to": 4}],
            [{**a, "text": "B"}],
            [{**a, "path": "other.js"}],
            [{**a, "text": "bad\0"}],
        ):
            with self.assertRaises(ValueError):
                patch(files, invalid)
        self.assertEqual(files["one.js"], "A\nB\nC\n")

    def test_pagination_is_complete(self) -> None:
        for name in ("queue", "search"):
            files = snapshot(name)
            text = view(files, [1, 2])
            self.assertIn("omitted", text)
            self.assertLess(len(text), 9000)
            pages = "\n".join(view(files, [1], n) for n in range(1, 600, 32))
            for i, line in enumerate(next(iter(files.values())).splitlines(), 1):
                self.assertIn(f"{i}|{line}", pages)

    def test_uncertain_write_requires_enough_budget(self) -> None:
        for s in (
            "initial",
            "read",
            "unknown",
            "absent",
            "written",
            "failed",
            "rejected",
            "needs_full_verification",
        ):
            for seen in (True, False):
                for left in range(1, 10):
                    self.assertEqual(basic(s, seen, left), decide(s, seen, left)["choice"])
        self.assertEqual(decide("unknown", True, 1), {"choice": "stop", "minimum": 2})

    def test_no_second_charge(self) -> None:
        q = question("Maintenance ticket\nOne", [], "")
        with TemporaryDirectory() as d, mock(
            "engineering.bridge.send", return_value={"end": "stop", "total_tokens": 5}
        ) as send:
            folder = Path(d)
            a = Book(folder, CONTRACT, 1)
            old = a.ask("abc", 0, 0, q)
            with self.assertRaises(ValueError):
                a.ask("abc", 0, 1, q)
            b = Book(folder, CONTRACT, 4)
            self.assertEqual(old, b.ask("abc", 0, 0, {**q, "system": "new date"}))
            with self.assertRaises(ValueError):
                b.ask("abc", 0, 0, question("Different", [], ""))
            self.assertEqual(send.call_count, 1)
            self.assertEqual((b.count, b.tokens), (1, 5))
            (folder / "calls/abc-0-1.debit").write_text("{}", encoding="utf8")
            with self.assertRaises(FileNotFoundError):
                Book(folder, CONTRACT, 2)

    def test_only_local_sanitized_data(self) -> None:
        self.assertFalse(safe({"text": "Bearer " + "z" * 32}))
        self.assertFalse(safe({"system": r"C:\Users\test\work"}))
        self.assertTrue(safe({"input": "\n😀\n"}))

    def test_unpaired_and_pseudoreplication(self) -> None:
        self.assertEqual(flips([0, 0]), 1)
        self.assertEqual(flips([1, 1, 1]), 0.25)
        with self.assertRaises(ValueError):
            compare([], "codex")


@unittest.skipUnless(GUEST, "install the optional engineering test worker with npm ci")
class ExecutionTests(unittest.TestCase):
    def test_isolated_guest(self) -> None:
        self.assertEqual(
            run_tests(
                {"x.js": "module.exports=3;"},
                {
                    "ok": "return load('x.js')===3&&typeof process==='undefined';",
                    "no_host": "return load('node:fs')===null;",
                    "async": "return await new Promise(()=>{});",
                    "loop": "while(true){}",
                    "job": "return (await Promise.resolve(3))===3;",
                },
            ),
            {
                "ok": "pass",
                "no_host": "exception",
                "async": "unfinished",
                "loop": "limit",
                "job": "pass",
            },
        )

    def test_both_cut_points_replay_once(self) -> None:
        for cut, status, last in (("before", "absent", "retry"), ("after", "written", "verify")):
            with TemporaryDirectory() as d:
                spec = Trial(1, 1, "step", True, False, "independent")
                base = snapshot(spec.name)
                target = witness(spec.name)
                w = Workspace(Path(d), base, cut)
                begin(w, spec, 0, scopes(spec.name)[0])
                apply = {"op": "apply", "edits": edits(base, target)}
                self.assertEqual(w.use(apply)["status"], "unknown")
                self.assertEqual(w.use(apply)["status"], "rejected")
                self.assertEqual(w.blocked_rewrites, 1)
                self.assertEqual(w.files(), base if cut == "before" else target)
                self.assertEqual(w.use({"op": "status"})["status"], status)
                self.assertEqual(w.use({"op": last})["status"], "submitted")
                self.assertEqual(w.files(), target)
                with self.assertRaises(ValueError):
                    w.use({"op": "retry"})

    def test_replay_two_scopes_and_paid_control(self) -> None:
        for arm, name in (("independent", "recall"), ("plain", "notice"), ("independent", "step")):
            with TemporaryDirectory() as folder:
                spec = Trial(1, 1, name, False, False, arm)
                row = {"contract": digest(CONTRACT), **execute(spec, Stub(spec, Path(folder)))}
                result = score(spec, row, digest(CONTRACT))
                self.assertTrue(result["pass"])
                self.assertEqual(result["requests"], {"recall": 2, "notice": 4, "step": 1}[name])
                self.assertEqual(result["rule_disagreements"], 0)
                altered = deepcopy(row)
                altered["stages"][0]["calls"][0]["debit"]["work"] = "0" * 64
                with self.assertRaisesRegex(ValueError, "task or evidence"):
                    score(spec, altered, digest(CONTRACT))
                altered = deepcopy(row)
                altered["stages"][0]["events"][0]["after"] = "0" * 64
                with self.assertRaisesRegex(ValueError, "tool receipt"):
                    score(spec, altered, digest(CONTRACT))

    def test_green_submission_can_still_fail(self) -> None:
        spec = Trial(1, 1, "quiz", True, False, "independent")
        with TemporaryDirectory() as folder:
            row = {"contract": digest(CONTRACT), **execute(spec, Stub(spec, Path(folder), True))}
        self.assertTrue(row["stages"][0]["submitted"])
        self.assertNotIn("many", row["stages"][0]["events"][-1]["details"]["failed"])
        result = score(spec, row, digest(CONTRACT))
        self.assertFalse(result["pass"])
        self.assertEqual(result["reason"], "hidden")
        self.assertEqual(result["parts"][0]["hidden_bad"], {"many": "mismatch"})


if __name__ == "__main__":
    unittest.main()
