"""Fault-injection checks on frozen records. Never connected to a model."""
from __future__ import annotations
from copy import deepcopy
import unittest

from challenge_agent.agent import PHASES
from checks.eleven.campaign import archive, schedule
from checks.eleven_extra.campaign import RESULT, sources
from checks.eleven_extra.score import FILE
from checks.eleven_review import analysis, audit, supplement, transfer, timing, verify, reader
from discovery.record import load
from engineering.workspace import revision
from deliberation.work import module


class Published(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.original = archive()

    def test_requests_are_physical_and_question_count_is_separate(self):
        account = audit.audit(self.original)
        self.assertEqual(account["physical"]["requests"], len(self.original["calls"]))
        self.assertEqual(account["operations"]["lookups"], 3 * account["operations"]["questions"])
        self.assertEqual(account["operations"]["paths"], 120)
        self.assertEqual(account["operations"]["interruptions"], 80)

    def test_tampering_before_or_after_inquiry_fails(self):
        for part in ("prediction", "observation", "handoff"):
            changed = deepcopy(self.original)
            p = changed["items"][0]["paths"]["decision"]
            step = p["decision"]["steps"][0]
            if part == "prediction":
                step["predictions"][0] = {"error": "exception"}
            elif part == "observation":
                step["receipts"][0]["source"] = "other"
            else:
                p["delivery"]["tests"][0]["mandatory"].pop()
            with self.subTest(part=part), self.assertRaises(ValueError):
                audit.audit(changed)

    def test_pairing_keeps_related_configurations_together(self):
        def row(key, m, a, b):
            return dict(
                name=key,
                id=key + str(m),
                arms=dict(a=dict(ok=a, first=1, picked=[1]), b=dict(ok=b, first=2, picked=[2])),
            )

        rows = [
            row("x", 0, True, False),
            row("x", 1, True, False),
            row("y", 0, False, True),
            row("y", 1, False, False),
        ]
        result = analysis.pairing(rows, "a", "b")
        self.assertEqual(result["by_task"], {"x": 2, "y": -1})
        self.assertEqual(result["drop_one"], [-1, 2])
        self.assertEqual(result["tail"], 1)

    def test_reject_forged_post_outcome_evidence(self):
        sample = next(
            x for x in load(RESULT) if x["name"] == "query" and x["drop"] is None and x["mode"] == 1
        )
        item = next(
            i
            for i in self.original["items"]
            if i["spec"]["name"] == "query" and i["spec"]["mode"] == 1
        )
        d = next(d for d, _, _ in schedule() if d.name == "query")
        bodies, slate = sources(self.original, item)

        def validate(row):
            versions = {revision(module(b)): module(b) for b in bodies}
            supplement.path(row, d, 1, slate, bodies, versions)

        validate(sample)
        for part in ("answer", "version", "price", "repair"):
            row = deepcopy(sample)
            if part == "answer":
                row["acquired"][0]["output"] = "other"
            if part == "version":
                row["slate"].reverse()
            if part == "price":
                row["spent"] = 1
            if part == "repair":
                row["attempts"][0]["body"] = "return [];"
            with self.subTest(part=part), self.assertRaises(ValueError):
                validate(row)

    def test_no_hidden_credit_for_a_hold_or_missing_alternative(self):
        previous = load(FILE)
        for prefix in ("full_", "missing_"):
            for stage in PHASES:
                row = previous["summary"][prefix + stage]
                self.assertEqual(row["ok"] + row["held"] + row["escaped"], row["n"])
                self.assertEqual(row["held"], row["held_with_good"] + row["held_without_good"])
                self.assertLessEqual(row["spend"], 3 * row["n"])

    def test_stale_historical_approval_is_not_transferable(self):
        data = load(transfer.PATH)
        paths = next(iter(data["table"].values()))["paths"]
        next(p for p in paths if p["receipt"])["receipt"]["binding"] = "other"
        with self.assertRaises(ValueError):
            verify.historical(data)

    def test_changed_forecasts_cannot_be_compared_for_speed(self):
        records = load(timing.FILE)
        records[0]["digest"] = "detached"
        with self.assertRaises(ValueError):
            timing.verify(records)

    def test_browser_programs_are_inert(self):
        html = reader.OUTPUT.read_text("utf8")
        payload = html.split('id="data">', 1)[1].split("</script>", 1)[0]
        self.assertNotIn("<", payload)
        self.assertIn("default-src 'none'", html)
        self.assertNotIn('src="http', html)
        self.assertNotIn("unsafe-eval", html)
