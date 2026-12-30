"""Reference and intent checks are diagnostic only."""

from __future__ import annotations

import json
import unittest
from checks.green_review.intent import CONTROL, label_controls, one, summarize
from checks.responsibility.campaign import play
from tests.test_green_review import VM, receipt, fake, trial


class Interpretation(unittest.TestCase):
    def test_identical_observations_support_incompatible_actions(self):
        cases = json.loads(CONTROL.read_bytes())
        self.assertEqual(len(cases), 16)
        for record in cases.values():
            new, old = record["contract"], record["legacy"]
            self.assertEqual((new["status"], old["status"]), ("clear", "witness"))
            self.assertEqual(new["binding"], old["binding"])
            self.assertEqual(new["observations"], old["observations"])
            self.assertEqual([r["value"] for r in new["observations"]], [True, True, False, True])
            self.assertEqual(old["observations"], old["repeated"])

    @unittest.skipUnless(VM, "requires QuickJS")
    def test_mislabeled_contracts_on_passing_controls(self):
        self.assertEqual(label_controls(), json.loads(CONTROL.read_bytes()))

    @unittest.skipUnless(VM, "requires QuickJS")
    def test_actual_fault_and_mislabeled_feature_are_distinguished(self):
        def change(*params):
            c = fake(*params)
            e = c["reply"]["plan"]["experiments"][0]
            e.update(
                body="const f=load('stringifyNumber.js').stringifyNumber;return f({value:3,showPlus:stress});",
                anchor="Support showPlus:true",
                duty="Check positive number rendering",
            )
            return c

        red, _ = play(trial(1, "control"), change, "fixture")
        fault, _ = receipt(1, "fault")
        self.assertTrue(red["arms"]["discover"]["alert"])
        negative, positive = one(red), one(fault)
        self.assertEqual(negative["verdicts"][0]["reference"]["status"], "witness")
        self.assertEqual(positive["verdicts"][0]["reference"]["status"], "clear")
        total = summarize({"alerts": [negative, positive]})["paired"]
        self.assertEqual(total["also_red"], 1)
        self.assertEqual(total["any_clear"], 1)
        self.assertEqual(total["alerts"], 2)


if __name__ == "__main__":
    unittest.main()
