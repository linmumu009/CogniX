"""Controls for future-fault simulations. No call to a model and no recorded output."""

from __future__ import annotations

import json
import unittest

from checks.engineering.ledger import text_hash
from checks.green_review.mutations import EDITS
from checks.green_review.portability import panel, PANEL, sites, summarize, variant
from checks.green_review.source import HERE
from checks.responsibility.variants import paired
from engineering.workspace import revision
from checks.responsibility.campaign import play
from tests.test_green_review import VM, INSTALLED, receipt, trial, fake


class ExtraPanel(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.report = json.loads(PANEL.read_bytes())

    def test_held_out_revisions_unique_and_frozen(self):
        self.assertEqual(self.report["source"], text_hash(HERE / "mutations.py"))
        patches = {revision(variant(k, e)) for k, items in EDITS.items() for e in items}
        self.assertEqual(len(patches), 48)
        self.assertTrue(patches.isdisjoint(revision(paired(k, True)) for k in EDITS))
        self.assertEqual(patches, {x["revision"] for x in self.report["copies"] if x["issue"]})
        self.assertTrue(
            all(len(x["additional"]) == int(x["issue"] is not None) for x in self.report["copies"])
        )

    def test_frequency_is_different_from_unique_coverage(self):
        cases = [x for x in self.report["copies"] if x["issue"]]
        union = [{"revision": r["revision"], "hits": [1]} for r in cases]
        blank = [{**v, "hits": []} for v in union]
        banks = [
            {"offered": 1, "outcomes": union},
            {"offered": 0, "outcomes": blank},
            {"offered": 1, "outcomes": union},
        ]
        s = summarize({"banks": banks}, self.report)
        self.assertEqual(
            (s["n"], s["detected"], s["fixed_unique"], s["extra_unique"]), (144, 96, 34, 14)
        )
        self.assertEqual((s["unused"], s["ever"], s["always"]), (48, 48, 0))
        s = summarize({"banks": banks}, self.report, True)
        self.assertEqual(
            (s["n"], s["detected"], s["fixed_unique"], s["extra_unique"]), (114, 76, 27, 11)
        )

    @unittest.skipUnless(VM, "install the guest engine to replay a program")
    def test_only_green_donor_supported(self):
        def plus(*params):
            call = fake(*params)
            experiment = call["reply"]["plan"]["experiments"][0]
            experiment["duty"] = "Preserve unprefixed zero"
            experiment[
                "body"
            ] = "const {stringifyNumber:f}=load('stringifyNumber.js');return f({value:stress?0:-4,showPlus:true});"
            return call

        row, _ = play(trial(1, "control"), plus, "fixture")
        result = sites(row)
        self.assertEqual(result["offered"], 1)
        self.assertEqual(len(result["outcomes"]), 3)
        self.assertEqual([x["issue"] for x in result["outcomes"] if x["hits"]], ["unsigned_zero"])
        with self.assertRaises(ValueError):
            sites(receipt(1, "fault")[0])

    @unittest.skipUnless(VM and INSTALLED, "install the release and engine dependencies")
    def test_mutants_match_only_their_own_extra_observation(self):
        self.assertEqual(panel(), self.report)


if __name__ == "__main__":
    unittest.main()
