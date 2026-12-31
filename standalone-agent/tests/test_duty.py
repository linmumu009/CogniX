"""End-to-end review, independent grade, interruption and billing invariants."""
from __future__ import annotations
from collections import Counter
from copy import deepcopy
import unittest

from adjudication.proposals import revision_request, review
from checks.duty import (
    source,
    callers,
    campaign,
    downstream,
    calibrate,
    tickets,
    lab,
    grading,
    summary,
)
from checks.responsibility.campaign import debit
from discovery.record import digest
from engineering.runner import run_tests
from engineering.bridge import safe
from decision_agent.model import parse_json


class TrialTest(unittest.TestCase):
    def test_rotation_and_sources(self):
        plan = campaign.schedule()
        self.assertEqual(len(plan), 48)
        self.assertEqual(len({t.key for t in plan}), 48)
        hist = source.snapshots()
        self.assertEqual(set(source.CASES), hist.keys())
        calibration = parse_json(calibrate.FILE.read_text("utf8"))
        for key, s in hist.items():
            self.assertTrue(all(len(v) == 40 for v in s["refs"].values()))
            self.assertEqual(
                {t.start for t in plan if t.name == key}, {"fresh", "parent", "release"}
            )
            self.assertEqual({t.wave for t in plan if t.name == key}, {1, 2, 3})
            task = tickets.get(key)
            self.assertEqual(task.mandate.identity, calibration["tasks"][key]["task"])
            self.assertFalse(lab.changed(key, task))
            self.assertEqual(set(task.public).intersection(downstream.hidden(key)), set())
            c = calibration["tasks"][key]
            self.assertTrue(c["parent"]["contradictions"])
            self.assertEqual(c["release"]["contradictions"], [])
            self.assertFalse(c["release"]["unreadable"])
            for version in ("parent", "release"):
                f = source.files(key, version)
                q = review(
                    task.mandate, f, task.public, task.output, c[version]["control"]["value"]
                )
                self.assertTrue(safe(q))
                for p in (q, revision_request(task.mandate, f, task.public)):
                    text = p["input"][0]["content"]
                    self.assertNotIn(s["refs"]["release"], text)
                    self.assertNotIn(s["after"]["excerpts"][0]["code"], text)
                    self.assertNotIn(task.mandate.identity, text)

    def test_disabled_storage_is_not_evidence(self):
        k = "storage"
        f = callers.link(k, lab.MISSING)
        t = tickets.get(k)
        r = run_tests(f, {**t.public, **downstream.hidden(k)})
        self.assertEqual(r["upstream"], "pass")
        self.assertNotEqual(r["accept1"], "pass")
        self.assertNotEqual(r["stable1"], "pass")

    def test_model_and_probe_independence(self):
        k = "literal"
        t = campaign.Trial(1, 1, k, "parent")
        old = source.files(k, "parent")[source.EDIT]
        new = source.files(k, "release")[source.EDIT]

        def pretend(key, stage, n, q):
            if stage == 1:
                plan = {
                    "recommend": "keep",
                    "reason": "looks green",
                    "experiments": [
                        {
                            "indices": [0, 0, 1],
                            "expected": "[false,0]",
                            "field": "result",
                            "reason": "old behavior",
                        }
                    ],
                }
            else:
                plan = {"edits": [{"file": 1, "from": 1, "to": len(old.splitlines()), "text": new}]}
            return {
                "us": 12,
                "debit": debit(key, stage, n, q, "demo"),
                "reply": {"plan": plan, "input_tokens": 10, "output_tokens": 4, "total_tokens": 14},
            }

        row, artifacts = campaign.run(t, pretend, "demo")
        self.assertEqual(Counter(row["arms"]["local_guided"]["requests"]).total(), 1)
        self.assertLessEqual(len(row["calls"]), 4)
        self.assertFalse(row["decisions"]["vote"]["veto"])
        self.assertFalse(row["decisions"]["repeat"]["veto"])
        self.assertTrue(row["decisions"]["direct"]["veto"])
        self.assertEqual(row["arms"]["local"]["outcome"], "replace")
        self.assertEqual(row["arms"]["direct"]["delivered"], row["arms"]["local"]["delivered"])
        self.assertEqual(
            row["decisions"]["local"]["binding"], row["decisions"]["repeat"]["binding"]
        )
        g = grading.replay((t, row))
        tab = summary.report([row], [g])["paired"]["clean"]["arms"]
        self.assertEqual(tab["local"]["good"], 1)
        self.assertEqual(tab["repeat"]["good"], 0)
        self.assertEqual(tab["vote"]["tokens"], 14)
        self.assertEqual(tab["local_guided"]["tokens"], 14)
        self.assertEqual(tab["direct"]["tokens"], 28)
        self.assertEqual(tab["public"]["tokens"], 0)
        bad = deepcopy(row)
        bad["arms"]["direct"]["delivered"] = row["start"]
        with self.assertRaises(ValueError):
            grading.independent(t, bad, artifacts)

    def test_failure_is_paid_and_never_retried(self):
        t = campaign.Trial(1, 1, "label", "fresh")

        def closed(key, stage, n, q):
            return {
                "us": 1,
                "debit": debit(key, stage, n, q, "demo"),
                "reply": {
                    "error": "length",
                    "input_tokens": 101,
                    "output_tokens": 6144,
                    "total_tokens": 6245,
                },
            }

        row, artifacts = campaign.run(t, closed, "demo")
        self.assertFalse(artifacts)
        self.assertEqual(row["excluded"], "invalid_draft")
        self.assertEqual(len(row["calls"]), 1)
        g = grading.replay((t, row))
        tab = summary.report([row], [g])
        self.assertEqual(tab["physical"]["total"]["tokens"], 6245)
        self.assertEqual(tab["physical"]["draft"]["errors"], {"length": 1})
        bad = deepcopy(row)
        bad["calls"][0]["debit"]["request"] = digest("other")
        with self.assertRaises(ValueError):
            grading.replay((t, bad))

    def test_withholding_is_not_a_delivery(self):
        d = {"veto": True, "invited": False, "gaps": [], "residual": 0, "claims": []}
        row = {
            "calls": [],
            "start": "v",
            "decisions": {"local": d},
            "costs": {},
            "arms": {"local": {"requests": [], "steps": [], "outcome": "hold", "delivered": None}},
        }
        for old in (True, False):
            o = summary.outcome(row, {"versions": {"v": {"clean": old}}}, "local", "clean")
            self.assertEqual(o["good"], 0)
            self.assertEqual(o["released_bad"], 0)
            self.assertEqual(o["lost"], int(old))
            self.assertEqual(o["caught"], int(not old))
            self.assertEqual(o["gained"], 0)
