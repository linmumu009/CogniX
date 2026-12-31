"""The same observation can require action, permit retention, or leave scope unresolved."""
from __future__ import annotations
from dataclasses import replace
import unittest

from adjudication.review import Review
from checks.authority import clients, edits, lab, finite, campaign, evaluation
from checks.responsibility.campaign import debit
from discovery.record import digest
from engineering.workspace import revision
from scope_agent.decision import Check, Charter, Reply, clarify, decide, plan
from scope_agent.confirmation import Confirm, Source


class AuthorityTest(unittest.TestCase):
    def test_exhaustive_budget_and_independent_solver(self):
        x = finite.totals()
        p = x["planning"]
        self.assertLess(p["0"]["resolved"], p["1"]["resolved"])
        self.assertLess(p["1"]["resolved"], p["2"]["resolved"])
        self.assertEqual(p["2"]["resolved"], 32 * 12)
        self.assertEqual(p["2"]["spent"], p["6"]["spent"])
        stress = x["stress"]
        for k in ("unstable", "incomplete", "unavailable", "two_unresolved", "three_sources"):
            self.assertEqual(stress[k]["wrong_clear"] + stress[k]["false_veto"], 0)
        self.assertGreater(stress["two_unresolved"]["unresolved"], 0)
        for k in ("one_wrong", "coherent_error"):
            self.assertGreater(stress[k]["false_veto"], 0)

    def test_choose_a_question_for_its_effect_on_the_action(self):
        c = clients.charter()

        def run(fields, n, i=3):
            return clarify(c, {f: digest(f) for f in fields}, "scope", clients.contact(i), n)

        for f in ([], ["layout"], ["data"], ["data", "silent"]):
            self.assertEqual(run(f, 2)["spent"], 0)
        self.assertTrue(run(["data"], 0)["veto"])
        self.assertEqual(run(["comments"], 0)["verdict"], "unresolved")
        self.assertEqual(run(["comments"], 2)["queries"][0]["question"], "note")
        self.assertEqual(run(["silent"], 2)["queries"][0]["question"], "notify")
        self.assertEqual(run(["comments", "bom"], 2)["queries"][0]["question"], "export")
        self.assertTrue(run(["comments", "bom"], 2)["veto"])
        self.assertFalse(run(["comments", "bom"], 2, 0)["veto"])
        self.assertEqual(run(["comments", "bom"], 2, 0)["spent"], 1)

    def test_no_false_certainty_without_an_authorized_domain(self):
        c = replace(clients.charter(), complete=False)
        d = clarify(c, {"data": "witness"}, "job", clients.contact(1), 4)
        self.assertEqual(d["spent"], 0)
        self.assertFalse(d["veto"])
        self.assertEqual(d["verdict"], "unconfirmed_authority")

        def stale(scope, k):
            return Reply("old epoch", k, True, True, True, False)

        self.assertRaises(ValueError, clarify, clients.charter(), {"bom": "test"}, "job", stale, 2)
        self.assertRaises(ValueError, Confirm, (Source("a", stale), Source("a", stale)), 2)
        self.assertRaises(ValueError, Charter, "x", "y", (("one",), ("one",)), (), True)

    def test_costly_checks_and_unknown_replies(self):
        c = Charter(
            "a", "1", (("good",), ("bad",)), (Check("costly", 2, 3), Check("cheap", 2, 2)), True
        )
        fit = plan(c.probes, 3, 2, 2, 3)
        self.assertEqual(fit.index, 1)
        self.assertIsNone(plan(c.probes, 3, 2, 1, 3).index)

        # Do not spend on an unavailable test twice. A bad control is inconclusive.
        def answer(key, k):
            return Reply(key, k, True, True, k == "costly", False)

        r = clarify(c, {"bad": "signal"}, "a", answer, 4)
        self.assertFalse(r["veto"])
        self.assertEqual(r["spent"], 2)
        self.assertEqual(r["verdict"], "unresolved")
        r = clarify(c, {"bad": "signal"}, "a", answer, 5)
        self.assertTrue(r["veto"])
        self.assertEqual(r["spent"], 5)

        def contradiction(key, k):
            return Reply(key, k, k == "cheap", k == "cheap", True, False)

        self.assertEqual(
            clarify(c, {"bad": "signal"}, "a", contradiction, 5, "all")["verdict"], "conflict"
        )

    def test_scope_transfer_and_old_proof_rejection(self):
        m = lab.mandate()
        f = edits.module("extension")
        d = lab.observe(f)
        self.assertEqual(campaign.fields(d), ["silent"])

        def apply(profile):
            return decide(
                m, revision(f), lab.questions(), d, clients.charter(), clients.contact(profile), 2
            )

        self.assertFalse(apply(10)["veto"])
        self.assertTrue(apply(11)["veto"])
        self.assertRaises(
            ValueError,
            decide,
            m,
            "other",
            lab.questions(),
            d,
            clients.charter(),
            clients.contact(10),
            2,
        )
        raw = Review(
            m, revision(f), lambda stage, points: [{"error": "limit"}] * len(points), lab.questions
        ).run("repeat")
        self.assertRaises(
            ValueError,
            decide,
            m,
            revision(f),
            lab.questions(),
            raw,
            clients.charter(),
            clients.contact(11),
            2,
        )

    def test_strict_host_parser_and_scope(self):
        self.assertEqual(
            lab.read_jsonc('{"note":"/*keep*/",// note\n"x":[1,],}'), {"note": "/*keep*/", "x": [1]}
        )
        with self.assertRaises(ValueError):
            lab.read_jsonc('{"same":1,"same":2}')
        self.assertRaises(ValueError, lab.bundle, {"system.js": "return;"})
        self.assertEqual(len(campaign.schedule()), 26)

    def test_matched_repair_and_no_oracle_leak(self):
        t = campaign.Trial(1, "annotation", "control")

        def call(key, stage, n, q):
            self.assertEqual(stage, 1)
            content = q["input"][0]["content"]
            self.assertNotIn("local tool settings", content)
            self.assertNotIn("keep comment", content)
            self.assertNotIn("writeRoutingSettings", content)
            return {
                "debit": debit(key, stage, n, q, "fixture"),
                "us": 0,
                "reply": {
                    "plan": {"source": edits.PORT},
                    "input_tokens": 8,
                    "output_tokens": 4,
                    "total_tokens": 12,
                },
            }

        row, _ = campaign.run(t, call, "fixture")
        g = evaluation.replay((t, row))
        stats = evaluation.report([row], [g])
        self.assertEqual(stats["physical"]["requests"], 1)
        self.assertEqual(stats["control"]["ask2"]["good"], 12)
        self.assertEqual(stats["control"]["ask2"]["requests"], 6)
        self.assertEqual(stats["control"]["any"]["false_veto"], 6)
        self.assertEqual(stats["control"]["ask2"]["false_veto"], 0)
        self.assertLess(stats["control"]["ask2"]["queries"], stats["control"]["all"]["queries"])
        self.assertEqual(row["roles"][0]["ask2"]["outcome"], "start")
        self.assertEqual(row["roles"][11]["ask2"]["outcome"], "replacement")
