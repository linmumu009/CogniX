from __future__ import annotations
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from challenge_agent.agent import follow
from challenge_agent.ideas import proposals, splice
from checks.eleven.services import domains
from checks.eleven_extra.campaign import grant, ROOT
from checks.eleven_extra.fresh import fresh
from deliberation.loop import Task, Offer
from deliberation.work import Bench
from discovery.record import encode, load


class Extra(unittest.TestCase):
    def test_independent_error_reopens_a_closed_decision(self):
        data = load(ROOT / "challenge_agent/example.json")
        task = Task(
            data["text"],
            tuple(data["public"]),
            tuple(Offer(r["input"]) for r in data["questions"]),
            data["source"],
        )

        def read(x):
            return task.source, [x["a"].upper(), x["b"].upper()]

        bench = Bench(task)
        slate = bench.predict(data["drafts"])
        with TemporaryDirectory() as folder:
            result = follow(
                task, data["drafts"], slate, read, Path(folder), budget=2, runtime=bench.rt
            )
            self.assertEqual(result["spent"], 2)
            self.assertEqual(len(result["events"]), 1)
            self.assertEqual(result["events"][0]["intent"]["kind"], "residual")
            self.assertIsNone(result["choices"]["residual"])
            self.assertTrue(result["delivery"]["submitted"])
            self.assertEqual(result["delivery"]["observations"], 5)
            self.assertNotIn(".trim()", (Path(folder) / "src-copy/port.js").read_text("utf8"))
            self.assertNotIn(result["choices"]["combined"], [x.version for x in slate])

    def test_permission_and_unstable_output_block(self):
        public = tuple(dict(input={"s": s}, output=s) for s in ("a", "b", "c"))
        task = Task("tags", public, (Offer({"s": "x"}),), "stable")
        drafts = ["return x.s;", 'return x.s.split("|").join("");']
        bench = Bench(task)
        slate = bench.predict(drafts)

        def limited(x):
            self.fail("unexpected reference access")

        def single(x):
            return x in ({"s": "K11|a"},)

        def good(x):
            self.assertTrue(single(x) or x == public[0]["input"])
            return task.source, x["s"].replace("|", "")

        def stale(x):
            return "expired", ""

        for balance, extension, which in [
            (3, None, 0),
            (1, ("s", "K11", single, limited), 0),
            (2, ("s", "K11", single, good), 1),
            (2, ("s", "K11", single, stale), None),
        ]:
            with self.subTest(balance=balance, expected=which), TemporaryDirectory() as folder:
                path = follow(
                    task,
                    drafts,
                    slate,
                    limited,
                    Path(folder),
                    runtime=bench.rt,
                    budget=balance,
                    extension=extension,
                )
                choice = path["choices"]["combined"]
                self.assertEqual(choice, slate[which].version if which is not None else None)
                self.assertEqual(path["held"], which is None)
                self.assertEqual(path["spent"], 0 if which == 0 else 2)
                if which is None:
                    self.assertIsNone(path["delivery"])

    def test_exclude_future_grades_and_unrelated_edits(self):
        for d in domains():
            approval = grant(d, 0)
            if approval:
                for x in fresh(d) + list(d.holdout + d.menu):
                    self.assertFalse(approval[2](x))
            else:
                self.assertIn(d.name, ("decimal", "bisect"))
        self.assertEqual(list(splice(["let a=1", "let b=1", "let a=2"])), [])
        self.assertEqual(
            list(proposals([{"input": {"s": "q"}}], ['return "!"'], "s", "", lambda x: False)), []
        )
