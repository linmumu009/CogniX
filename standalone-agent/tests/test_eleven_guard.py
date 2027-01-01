from __future__ import annotations

from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from checks.eleven_guard.campaign import ROOT, contract
from checks.eleven_guard.cross import deployments, condition
from discovery.record import load
from review_choice import run, plan
from deliberation.loop import Task, Offer


def job():
    data = load(ROOT / "challenge_agent/example.json")
    data["budget"] = 3
    data["questions"].extend(
        [
            dict(input=dict(a="e", b="t"), cost=1, output=["E", "T"]),
            dict(input=dict(a="?", b="!"), cost=2, output=["?", "!"]),
        ]
    )
    return data


class Review(unittest.TestCase):
    def test_crossed_inputs_are_paired_and_scoped(self):
        self.assertEqual(len(contract()["settings"]), 12)
        for d, m in deployments():
            task, lookup, ext = condition(d, m)
            self.assertEqual(task.public, d.task(0).public)
            self.assertNotEqual(task.source, d.task(m).source)
            self.assertEqual(lookup(d.public[0]), (task.source, task.public[0]["output"]))
            with self.assertRaises(ValueError):
                lookup(d.holdout[0])
            with self.assertRaises(ValueError):
                ext[-1](d.holdout[0])

    def test_challenge_repaired_body_before_export(self):
        data = job()
        for bad in (True, False):
            if bad:
                data["questions"][2]["output"] = ["e", "t"]
            else:
                data["questions"][2]["output"] = ["E", "T"]
            with TemporaryDirectory() as d:
                out = Path(d) / "test"
                path = run(data, out, "neighbor")
                self.assertEqual(path["spent"], 3)
                r = path["review"]
                self.assertEqual(r["plan"]["reason"], "neighbor")
                self.assertEqual(r["plan"]["menu"], [2])
                self.assertEqual((out / "src-copy/port.js").exists(), not bad)
                self.assertEqual(bool(r["chosen"]), not bad)
                self.assertEqual(r["check"]["steps"][0]["retracted"], bad)
                if not bad:
                    self.assertEqual(r["delivery"]["observations"], 6)

    def test_spent_credit_cannot_be_restored(self):
        data = job()
        data["budget"] = 2
        with TemporaryDirectory() as d:
            p = run(data, Path(d) / "ok", "neighbor")
            self.assertEqual(p["spent"], 2)
            self.assertEqual(p["review"]["plan"]["reason"], "no_budget")
            self.assertTrue(p["review"]["delivery"]["submitted"])
            task = Task(
                data["text"],
                tuple(data["public"]),
                tuple(Offer(x["input"], x["cost"]) for x in data["questions"]),
                data["source"],
            )
            for field in ("spent", "scope", "acquired"):
                changed = deepcopy(p["preview"])
                changed[field] = 0
                with self.assertRaises(ValueError):
                    plan(task, changed, "coverage")

    def test_no_withdrawal_uses_coverage(self):
        data = job()
        data["drafts"] = ["return [x.a.toUpperCase(),x.b.toUpperCase()];"]
        with TemporaryDirectory() as d:
            p = run(data, Path(d) / "fallback", "neighbor")
            self.assertEqual(p["review"]["plan"]["reason"], "coverage")
            self.assertTrue(p["review"]["chosen"])
            self.assertEqual(p["review"]["check"]["lookups"], 3)
