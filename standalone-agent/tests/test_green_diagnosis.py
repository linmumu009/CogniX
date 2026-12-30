"""Regression tests for the post-score analyses. No model or JS calls."""

import json
from unittest import TestCase
from checks.green_review import diagnosis as d, engine_differences as parser
from checks.green_review.independent import reconstruct
from checks.responsibility.ledger import records
from checks.responsibility.corpus import get
from responsibility.lab import cells
from discovery.record import digest


class FollowupTests(TestCase):
    @classmethod
    def setUpClass(cls):
        cls.by_id = {row["trial"]["key"]: row for row in records()}
        cls.result = json.loads(d.FILE.read_bytes())

    def test_separated_assertions_exhaust_original_return(self):
        for key, (name, labels) in d.PARTS.items():
            original = get(key).hidden[name]
            parts = d.split(key)
            self.assertEqual(tuple(parts), labels)
            self.assertIn("numeric_1", parts)
            starts, expressions = zip(
                *(s.removesuffix(";").rsplit("\nreturn ", 1) for s in parts.values())
            )
            self.assertEqual(len(set(starts)), 1)
            self.assertEqual(
                starts[0] + "\nreturn " + "&&".join(expressions), original.removesuffix(";")
            )

    def test_no_analyst_credit(self):
        for number, status in self.result["strict_flags"].items():
            r = self.by_id[number]
            files = reconstruct(r)
            initial = files["initial"]
            changed = d.exact_boolean(status["name"], initial)
            self.assertNotIn(changed, files.values())
            self.assertTrue(status["analyst_change"]["pass"])
            for arm, values in status["components"].items():
                self.assertIn(arm, files)
                self.assertEqual([k for k, v in values.items() if v != "pass"], ["numeric_1"])

    def test_no_change_to_original_measures(self):
        for change in self.result["measurements"]:
            k = change["key"]
            probe, original = d.recorded(self.by_id[k], change["turn"], change["slot"])
            self.assertNotEqual(probe["body"], change["body"])
            self.assertEqual(d.instrument(k, probe["body"]), change["body"])
            before = change["tests"]["initial"]["original"]
            self.assertEqual(before["observations"], original["observations"])
            self.assertEqual(before["status"], original["status"])
            self.assertEqual(change["tests"]["reference"]["modified"]["status"], "clear")

    def test_ownership_risk_is_not_the_same_as_a_formal_failure(self):
        sample = self.result["ownership"]["g098"]
        self.assertEqual(
            sample["initial"], {"normal": "pass", "chats_only": "mismatch", "rebase": "mismatch"}
        )
        self.assertEqual(set(sample["reading"].values()), {"pass"})
        self.assertEqual(sample["discover"], sample["initial"])
        original = json.loads(d.GRADES.read_bytes())
        g = next(b for b in original["blocks"] if b["key"] == "g098")
        self.assertTrue(g["initial"]["pass"] and g["discover"]["pass"])

    def test_discrepancies_match_by_id_and_program(self):
        original = json.loads(parser.ENGINES.read_bytes())["differences"]
        details = json.loads(parser.FILE.read_bytes())
        self.assertCountEqual(
            [x["program"] for x in original], [x["wrapped"] for x in details["cells"]]
        )
        r = self.by_id[details["trial"]]
        c = get(r["trial"]["name"]).change(reconstruct(r)["initial"])
        for item in details["cells"]:
            i, j = divmod(int(item["cell"]), 4)
            p, ref = d.recorded(r, 0, i)
            self.assertEqual(ref["status"], "invalid")
            body = cells(c, p)[j][1]
            self.assertEqual(item["raw"], digest(body))
            self.assertEqual(item["wrapped"], digest(parser.parse_checks(body)["wrapped"]))
