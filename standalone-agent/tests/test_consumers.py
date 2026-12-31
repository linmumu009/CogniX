"""Restricted consumers must not authorize blanket enforcement of differences."""
from __future__ import annotations
import unittest
from checks.authority import campaign, edits
from checks.duty_review import consumers, reality
from checks.responsibility.campaign import debit
from decision_agent.model import parse_json


class Consumers(unittest.TestCase):
    def test_same_bytes_do_not_imply_a_no_write_requirement(self):
        table = parse_json(reality.CAL.read_text("utf8"))
        for k in ("touch", "extension"):
            self.assertEqual(table[k]["fields"], ["silent"])
            for customer in consumers.C:
                self.assertTrue(table[k][customer]["old"]["approved"])
        self.assertTrue(table["marker"]["extension"]["old"]["trigger"])
        self.assertTrue(table["marker"]["restart"]["old"]["approved"])
        self.assertTrue(table["space"]["restart"]["old"]["trigger"])
        self.assertTrue(table["space"]["extension"]["old"]["approved"])
        self.assertNotEqual(
            reality.authority("extension").identity, reality.authority("restart").identity
        )

    def test_calibration_is_historical_and_witnesses_do_not_overlap(self):
        saved = parse_json(consumers.FILE.read_text("utf8"))
        self.assertEqual(saved["source"], consumers.archive.CURRENT)
        for k, record in saved["assertions"].items():
            self.assertNotEqual(consumers.scenario(k)[0], consumers.scenario(k, True)[0])
            text = "".join(record["lines"].values())
            for expr in consumers.expressions(k).values():
                self.assertIn(expr, text)
            f = edits.module("port")
            self.assertTrue(reality.test(k, f, again=True)["approved"])
            self.assertEqual(consumers.shadow(f, k), [])
            self.assertEqual(
                consumers.observation(f, k, "disable"), {"value": {"missing_module": "disabled"}}
            )

    def test_no_proof_of_completeness(self):
        other = reality.alternate_sources()
        a = reality.calibrated(("context", other["context"]))[1]
        self.assertEqual(a["fields"], [])
        self.assertTrue(a["restart"]["old"]["trigger"])
        self.assertEqual(a["restart"]["shadow"], ["comments"])
        late = reality.calibrated(("late", other["late"]))[1]
        self.assertTrue(late["restart"]["old"]["approved"])
        self.assertEqual(late["restart"]["shadow"], ["comments"])

    def test_identical_offers_are_charged_only_for_a_veto(self):
        t = campaign.Trial(1, "marker", "control")

        def propose(key, stage, n, question):
            self.assertEqual(stage, 1)
            return {
                "debit": debit(key, stage, n, question, "case"),
                "us": 0,
                "reply": {
                    "plan": {"source": edits.PORT},
                    "input_tokens": 5,
                    "output_tokens": 4,
                    "total_tokens": 9,
                },
            }

        row, _ = campaign.run(t, propose, "case")
        results = reality.evaluate((t, row))
        a = results["restart"]["actions"]
        self.assertEqual(a["any"]["false_veto"], 1)
        self.assertEqual(a["any"]["tokens"], 9)
        self.assertEqual(a["direct"]["decision"], "start")
        self.assertEqual(a["direct"]["tokens"], 0)
        b = results["extension"]["actions"]
        self.assertEqual(b["public"]["bad"], 1)
        for name in ("prompted", "direct", "any"):
            self.assertEqual(b[name]["decision"], "replacement")
            self.assertEqual(b[name]["gain"], 1)
            self.assertEqual(b[name]["tokens"], 9)
        totals = reality.report([(row, results)])
        self.assertEqual(totals["extension"]["control"]["direct"]["gain"], 1)


if __name__ == "__main__":
    unittest.main()
