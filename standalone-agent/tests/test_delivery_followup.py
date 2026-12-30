"""Keep exploratory controls tied to the upstream record, without editing the score."""
from __future__ import annotations
from copy import deepcopy
import json
from unittest import TestCase
from checks.delivery_review import followup, gates, limits, reconcile
from checks.lineage import grading, ledger
from discovery.record import digest


class FollowupTests(TestCase):
    @classmethod
    def setUpClass(cls):
        cls.study = followup.Diagnostic()
        cls.d = cls.study.run()
        cls.g = {b["key"]: b for b in reconcile.read(grading.GRADES)["blocks"]}

    def test_diagnostics_are_recorded_separately(self):
        followup.verify_tables()
        self.assertEqual(reconcile.read(followup.FILE), self.d)
        cross = reconcile.read(followup.BROWSER)["tests"]
        self.assertEqual(len(cross), len(self.study.jobs))
        for k, files, programs, expected in self.study.jobs:
            self.assertEqual(cross[k]["observed"], expected)
            self.assertEqual(cross[k]["programs"], digest(programs))
            self.assertEqual(cross[k]["version"], followup.revision(files))

    def test_wrong_scheduled_program_is_not_excused(self):
        findings = deepcopy(reconcile.read(gates.VM)["differences"])
        self.assertEqual(len(findings), 2)
        timer = self.d["timers"]
        versions = [timer["inputs"][a] for a in ("base", "fixed")]
        with self.assertRaisesRegex(ValueError, "different program"):
            followup.paired_warnings(findings, "h015", "held-edits", versions, "unrelated body")
        self.assertIn("setTimeout", timer["quickjs"]["error"])
        self.assertEqual(timer["scheduled"], {**timer["sync"], "mode": "cb"})
        self.assertEqual(timer["both"], "clear")

    def test_initial_default_disambiguates_the_caller(self):
        case = self.d["outputs"]
        s = case["sample"]
        self.assertTrue(s["output.normal"])
        self.assertFalse(s["command.normal"])
        self.assertIsNone(s["caller"]["inherited"])
        self.assertEqual(s["without_default"]["inherited"], 80)
        self.assertEqual(s["with_default"]["inherited"], 7)
        self.assertEqual(case["repair"]["caller"]["inherited"], 80)
        self.assertEqual(case["correction"]["caller"]["inherited"], 80)
        self.assertEqual(case["correction"]["contrasts"][-1], s["contrasts"][-1])
        self.assertNotEqual(
            case["repair"]["caller"]["again"], case["correction"]["caller"]["again"]
        )
        self.assertTrue(self.g["h009"]["discover"]["pass"])
        self.assertFalse(self.g["h009"]["reading"]["pass"])

    def test_acyclic_hook_is_a_new_check_not_a_new_label(self):
        self.assertTrue(self.g["h018"]["initial"]["pass"])
        raw = self.d["replacer"]
        v = raw["correction"]
        self.assertEqual(json.loads(v["plain"]), {"a": 4})
        self.assertEqual(json.loads(v["viaHook"]), {"a": 3})
        self.assertNotEqual(v["missing"], v["nativeMissing"])
        self.assertEqual(raw["short"]["missing"], v["nativeMissing"])
        self.assertEqual(raw["short"]["viaHook"], v["native"])

    def test_repeated_request_and_end_to_end_failure(self):
        self.assertEqual(self.d["duplicates"], [["h015", "h021"]])
        data = self.d["arrays"]["chain"]
        self.assertEqual(data["h021.initial"], data["h015.initial"])
        for name in ("h006.short", "h015.initial", "h021.initial"):
            self.assertTrue(data[name]["copied"])
            self.assertEqual(data[name]["tokenized"], [0, False, "", 1])
            self.assertEqual(data[name]["end"], [1])
        for name in ("h006.initial", "h015.fixed"):
            self.assertEqual(data[name]["end"], [0, False, "", 1])
        self.assertEqual(self.study.rows["h021"]["arms"]["fixed"]["outcome"], "hold")
        self.assertEqual(self.study.rows["h015"]["arms"]["fixed"]["outcome"], "model")

    def test_admission_and_affected_arms_only(self):
        rows = ledger.records()
        result = limits.summarize(gates.cohorts(True), rows)
        self.assertEqual(result, reconcile.read(limits.FILE)["upstream"])
        self.assertEqual(len(rows), 24)
        self.assertEqual(sum(x["all"]["requests"] for x in result["physical"].values()), 62)
        self.assertEqual(sum(x["length"]["requests"] for x in result["physical"].values()), 21)
        s = result["panels"]["historical"]
        self.assertEqual(s["bounds"]["discover"]["upper_clean"], 14)
        self.assertEqual(s["passed_fixed"]["discover"]["net"], 0)
        self.assertEqual(result["panels"]["fresh"]["passed_fixed"]["discover"]["gained"], ["h009"])
        self.assertEqual(
            sum(x["not_admitted"] == "need_1_to_16_edits" for x in rows if not x["arms"]), 3
        )
