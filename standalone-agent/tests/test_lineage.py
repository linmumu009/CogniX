"""Offline controls for new upstream tasks. Mocks are never persisted as live records."""
from __future__ import annotations

from collections import Counter
from copy import deepcopy
from unittest import TestCase
from unittest.mock import patch

from checks.lineage import ledger, campaign, grading, calibration, tickets, runtime, source
from checks.responsibility import ledger as main
from checks.responsibility.campaign import debit
from discovery.record import digest
from engineering.bridge import safe
from engineering.workspace import revision
from responsibility.proposals import design, visible


def find(k, start):
    return next(t for t in campaign.schedule() if (t.name, t.start) == (k, start))


def model(t, *, direct=False, invalid=False, design_error=False, contract="test"):
    def ask(key, stage, turn, q):
        arm = campaign.LABELS[stage]
        theta = {"edits": []}
        if arm == "discover" and turn == 0:
            theta = {"recommend": "keep", "reason": "test", "experiments": []}
        elif arm == "initial" and invalid:
            theta = {"edits": []}
        elif arm == "short" and not direct:
            theta = {"edits": []}
        else:
            ticket = tickets.get(t.name)
            base = ticket.base if arm == "initial" else tickets.paired(t.name, True)
            correct = next(iter(tickets.paired(t.name, False).values()))
            theta = {
                "edits": [
                    {
                        "file": 1,
                        "from": 1,
                        "to": len(next(iter(base.values())).splitlines()),
                        "text": correct,
                    }
                ]
            }
        reply = {"plan": theta}
        if design_error and arm == "discover" and not turn:
            reply = {"error": "length"}
        return {
            "debit": debit(key, stage, turn, q, contract),
            "reply": {**reply, "total_tokens": 7, "input_tokens": 5, "output_tokens": 2, "ms": 4},
            "us": 4000,
        }

    return ask


class CampaignTests(TestCase):
    def test_balanced(self):
        plan = campaign.schedule()
        self.assertEqual(len(plan), 24)
        self.assertEqual(len({t.key for t in plan}), 24)
        for label in ("control", "fault", "sample"):
            self.assertEqual(
                Counter((t.short_first, t.early) for t in plan if t.start == label),
                {(a, b): 2 for a in (True, False) for b in (True, False)},
            )
        for k in source.CASES:
            self.assertEqual({t.start for t in plan if t.name == k}, {"control", "fault", "sample"})
            self.assertNotEqual(find(k, "control").early, find(k, "fault").early)
            self.assertNotEqual(find(k, "control").short_first, find(k, "fault").short_first)
        for wave in range(1, 4):
            self.assertEqual({t.name for t in plan if t.wave == wave}, set(source.CASES))
        self.assertLessEqual(ledger.CAP + ledger.FIRST["requests"], main.CAP)

    def test_public_view(self):
        for k in source.CASES:
            t = tickets.get(k)
            c = t.change(tickets.paired(k, True))
            for request in (campaign.directly(c), design(c)):
                self.assertTrue(safe(request))
                content = request["input"][0]["content"]
                self.assertIn(visible(c), content)
                self.assertNotIn(t.hidden[runtime.LATER], content)
                self.assertNotIn(runtime.LATER, content)
                self.assertNotIn(source.archive()[k]["refs"]["corrected"], content)
                for body in t.fixed.values():
                    self.assertNotIn(body, content)

    def test_public_and_retrospective_disagreement(self):
        frozen = calibration.validate()
        self.assertEqual(
            {k for k, x in frozen.items() if x["submitted"]["fixed"]}, {"output", "array", "word"}
        )
        for x in frozen.values():
            self.assertTrue(x["corrected"]["pass"])
            self.assertEqual(x["submitted"]["hidden"][runtime.LATER], "mismatch")
            self.assertFalse(x["submitted"]["public"])
            self.assertEqual(set(x["without_module"]), {runtime.PRIOR, runtime.LATER})

    def test_generated_is_checked_and_never_rerolled(self):
        t = find("negative", "sample")
        row, versions = campaign.play(t, model(t, invalid=True), "test")
        self.assertFalse(row["arms"])
        self.assertFalse(versions)
        self.assertEqual(len(row["calls"]), 1)
        self.assertEqual(grading.verify(t, row)["excluded"], row["not_admitted"])
        good, copies = campaign.play(t, model(t), "test")
        self.assertEqual(copies["candidate"], tickets.paired(t.name, False))
        self.assertTrue(grading.verify(t, good)["initial"]["pass"])
        self.assertEqual(len(good["calls"]), 3)

    def test_counterfactuals_use_one_advice_and_hold_failed_design_separate(self):
        t = find("negative", "fault")
        r, v = campaign.play(t, model(t, direct=True, design_error=True), "test")
        self.assertEqual(len(r["calls"]), 2)
        self.assertEqual(v["short"], tickets.paired(t.name, False))
        self.assertEqual(v["discover"], v["initial"])
        g = grading.verify(t, r)
        s = grading.aggregate([r], [g])
        full = s["panels"]["historical"]["full"]["totals"]
        self.assertEqual(full["short"]["clean"], 1)
        self.assertEqual(full["discover"]["clean"], 0)
        self.assertEqual(full["selective"]["total_tokens"], 14)
        self.assertEqual(full["selective"]["clean"], 0)
        self.assertEqual(s["amount"]["total_tokens"], 14)
        self.assertEqual(s["status"], {"ok": 1, "length": 1})
        self.assertEqual(full["fixed_short"]["requests"], 1)
        r["calls"][0]["debit"]["work"] = "not-the-request"
        with self.assertRaises(ValueError):
            grading.verify(t, r)

    def test_fixed_first_keeps_its_original_guard(self):
        t = find("array", "fault")
        r, versions = campaign.play(t, model(t), "test")
        self.assertNotEqual(versions["initial"], versions["fixed"])
        g = grading.verify(t, r)
        self.assertTrue(g["fixed"]["pass"])
        scores = grading.policies(r, g)["scores"]["full"]
        for path in grading.PROJECTIONS:
            self.assertEqual(scores[path], scores["fixed"])
        bad = deepcopy(r)
        bad["arms"]["short"]["initial"] = revision(tickets.get(t.name).base)
        with self.assertRaises(ValueError):
            grading.independent(bad)

    def test_ledger_detects_duplicate_ids(self):
        t = find("negative", "sample")
        r, _ = campaign.play(t, model(t, invalid=True, contract=digest({})), digest({}))
        with patch.object(ledger, "locked", return_value={}), patch.object(
            campaign, "schedule", return_value=[t]
        ):
            ledger.validate([r])
            r["calls"].append(deepcopy(r["calls"][0]))
            with self.assertRaisesRegex(ValueError, "duplicate"):
                ledger.validate([r])

    def test_upstream_score_does_not_backfill_analyst_conditions(self):
        g = {"public": {}, "fixed": {"foo": "mismatch"}, "hidden": {"more": "mismatch"}}
        self.assertFalse(grading.errors(g, "upstream"))
        self.assertTrue(grading.errors(g, "behavior"))
        g["hidden"][runtime.LATER] = "mismatch"
        self.assertEqual(len(grading.errors(g, "upstream")), 1)
        self.assertEqual(len(grading.errors(g, "full")), 3)
