"""Offline checks for the cumulative study reader and post-repair diagnostics."""
from __future__ import annotations
import csv
from copy import deepcopy
from io import StringIO
from unittest import TestCase

from checks.delivery_review import gates, limits, memory, publish, reconcile
from checks.lineage import campaign, grading, tickets
from discovery.record import digest
from tests.test_lineage import find, model


def donor(index, version, *, task="negative", state="keep", status="clear"):
    return {
        "trial": {"index": index, "name": task, "key": str(index)},
        "initial": version,
        "arms": {
            "discover": {
                "outcome": state,
                "investigations": [
                    {"experiments": [{"body": "never executed"}], "results": [{"status": status}]}
                ],
            }
        },
    }


class MemoryTests(TestCase):
    def test_latest_distinct_earlier_public_scope(self):
        starts = [
            donor(1, "a"),
            donor(2, "b"),
            donor(3, "c", state="hold"),
            donor(4, "d", status="invalid"),
            donor(5, "e", task="array"),
            donor(6, "b"),
            {"trial": {"index": 7}, "arms": {}},
            donor(8, "a"),
        ]
        pairs = list(memory.chronological(starts, tickets.get))
        self.assertEqual(
            [(t["trial"]["index"], s and s["trial"]["index"]) for t, s in pairs],
            [(1, None), (2, 1), (3, 2), (4, 2), (5, None), (6, 1), (8, 6)],
        )
        with self.assertRaisesRegex(ValueError, "chronological"):
            list(memory.chronological(starts[::-1], tickets.get))
        for wrong in (donor(2, "b"), donor(1, "b", task="array"), donor(1, "a")):
            with self.assertRaises(ValueError):
                memory.replay((donor(2, "a"), wrong), True)

    def test_repeated_measurement_rebinds_both_sides(self):
        t = tickets.get("negative")
        c = t.change(tickets.paired("negative", True))
        probes = [{"kind": "contract", "body": "diagnosis"}]
        values = [{"value": v} for v in (False, True, False, False)]
        z = {
            "binding": c.binding(),
            "probe": digest(probes[0]),
            "status": "witness",
            "observations": values,
            "repeated": deepcopy(values),
        }
        self.assertEqual(reconcile.measured(c, probes, [z]), 8)
        z["repeated"][-1]["value"] = True
        with self.assertRaisesRegex(ValueError, "finding"):
            reconcile.measured(c, probes, [z])
        z["status"] = "unstable"
        self.assertEqual(reconcile.measured(c, probes, [z]), 8)
        with self.assertRaisesRegex(ValueError, "unrelated"):
            reconcile.measured(t.change(t.base), probes, [z])

    def test_no_probe_is_not_clear_and_a_failed_control_is_not_a_witness(self):
        self.assertEqual(gates.gate([]), "untested")
        self.assertEqual(gates.gate(["clear", "control_failed"]), "unresolved")
        self.assertEqual(gates.gate(["invalid", "witness"]), "witness")
        self.assertEqual(gates.gate(["clear", "clear"]), "allow")

    def test_pair_directions_are_separate_from_timeseries(self):
        def one(side, status, opposite):
            r = {
                "trial": {"start": side},
                "arms": {"discover": {"investigations": [{"results": [{"status": status}]}]}},
            }
            return memory.directed(r, {"opposite": [[{"status": opposite}]]})

        self.assertTrue(one("fault", "witness", "clear"))
        self.assertTrue(one("control", "clear", "witness"))
        self.assertFalse(one("control", "witness", "clear"))
        self.assertFalse(one("fault", "witness", "invalid"))
        self.assertIsNone(one("sample", "clear", "witness"))

    def test_primary_published_readings_against_receipts(self):
        reconcile.verify(False)

    def test_bounds_only_change_affected_dispositions(self):
        pairs = gates.cohorts(False)
        summary = limits.summarize(pairs, gates.primary.records())
        for panel, v in summary["panels"].items():
            for a, x in v["bounds"].items():
                self.assertEqual(x["upper_clean"] - x["lower_clean"], len(x["affected"]))
                self.assertEqual(x["upper_clean"] - x["clean"], len(x["potential"]))
                self.assertTrue(set(x["potential"]) <= set(x["affected"]))
                if a == "fixed":
                    self.assertEqual(x["upper_clean"], x["lower_clean"])
            self.assertEqual(
                v["bounds"]["reading"]["affected"], v["bounds"]["discover"]["affected"]
            )
            for a, x in v["passed_fixed"].items():
                self.assertEqual(x["net"], x["repaired"] - x["lost"])
                self.assertEqual(x["n"], x["good"] + x["bad"])
                self.assertFalse(set(x["gained"]) & set(x["lost_keys"]))
        main = summary["panels"]["paired"]["passed_fixed"]["discover"]
        self.assertEqual((main["n"], main["net"], main["tokens"]), (78, 27, 524935))
        self.assertEqual(sum(x["all"]["requests"] for x in summary["physical"].values()), 264)


class ComparisonTests(TestCase):
    @classmethod
    def setUpClass(cls):
        t = find("negative", "fault")
        ask = model(t, direct=True)

        def simulated(key, stage, turn, q):
            val = ask(key, stage, turn, q)
            if campaign.LABELS[stage] == "discover" and not turn:
                val["reply"]["plan"] = {
                    "recommend": "repair",
                    "reason": "test",
                    "experiments": [
                        {
                            "kind": "contract",
                            "anchor": "Allow negative decimal numbers",
                            "duty": "The uppercase exponent must work too.",
                            "body": "const c=new (load('negative.js').Command)(); return c.negativeNumberArg(stress?'-1E3':'-1');",
                        }
                    ],
                }
            return val

        r, v = campaign.play(t, simulated, "test")
        cls.initial = v["initial"]
        rejected = find("negative", "sample")
        s, _ = campaign.play(rejected, model(rejected, invalid=True), "test")
        cls.rows = [r, s]
        g = grading.verify(t, r)
        blocks = [g, grading.verify(rejected, s)]
        cls.scores = {
            "receipts": "SIMULATION",
            "blocks": blocks,
            "report": grading.aggregate(cls.rows, blocks),
        }
        cls.block = gates.measure((r, g), True)
        cls.ticket = tickets.get(t.name)

    def test_all_actual_starts_and_shared_charge(self):
        by_id = publish.audit(self.rows, self.scores)
        self.assertEqual(len(by_id), 1)
        r, s = self.rows
        observed = by_id[r["trial"]["key"]]["observed"]
        self.assertEqual(
            self.scores["report"]["amount"]["requests"], len(r["calls"]) + len(s["calls"])
        )
        self.assertEqual(sum(d["requests"] for d in observed.values()), len(r["calls"]) + 1)
        self.assertEqual(self.scores["report"]["initial_generation"]["requests"], 1)
        self.assertEqual(publish.account([{"reply": {}}])["unknown"], 1)
        self.assertEqual(observed["discover"]["clear_sibling"], 1)
        self.assertEqual(observed["discover"]["clean"], 1)

    def test_cross_arm_deduplication_and_repair_origin(self):
        b = self.block
        reconcile.audit_edits(self.rows[0], self.scores["blocks"][0], b, self.initial, self.ticket)
        summary = gates.panel_totals([b])
        self.assertGreater(summary["counts"]["occurrences"], summary["counts"]["unique_in_block"])
        self.assertEqual(summary["edits"]["short"]["good"], 1)
        self.assertEqual(summary["after"]["discover"]["actual"], 1)
        self.assertEqual(summary["edits"]["any"]["veto_good"], 0)
        b = deepcopy(b)
        b["edits"][0]["origin"].pop()
        with self.assertRaisesRegex(ValueError, "unmatched candidate"):
            reconcile.audit_edits(
                self.rows[0], self.scores["blocks"][0], b, self.initial, self.ticket
            )

    def test_tampered_amount_panel_start_and_score_fail_closed(self):
        for key in (
            "amount",
            "panel",
            "path",
            "score",
            "arm",
            "start",
            "double",
            "probability",
            "route",
        ):
            with self.subTest(key=key), self.assertRaises(ValueError):
                s = deepcopy(self.scores)
                r = deepcopy(self.rows)
                report = s["report"]
                item = report["items"][0]
                if key == "amount":
                    report["amount"]["total_tokens"] += 7
                if key == "probability":
                    report["panels"]["historical"]["full"]["comparison"]["fixed"]["two_sided"] = 0
                if key == "double":
                    item["paths"]["selective"]["price"]["requests"] += 1
                if key == "route":
                    item["paths"]["fixed_discover"]["arm"] = "short"
                if key == "panel":
                    del report["panels"]["fresh"]
                if key == "path":
                    del item["paths"]["selective"]
                if key == "score":
                    item["scores"]["upstream"]["public"]["clean"] = 1
                if key == "arm":
                    del report["panels"]["historical"]["observed"]["short"]
                if key == "start":
                    r[0]["arms"]["fixed"]["initial"] = "other"
                    s["blocks"][0]["receipt"] = digest(r[0])
                publish.audit(r, s)

    def test_rejection_has_one_explicit_row_and_no_imputed_score(self):
        cells = list(csv.reader(StringIO(publish.table(self.rows, self.scores))))
        self.assertEqual(len(cells), 7)
        self.assertEqual({len(r) for r in cells}, {26})
        self.assertEqual(cells[-1][6], "0")
        self.assertTrue(cells[-1][7])
        self.assertFalse(any(cells[-1][9:]))
        self.assertEqual({r[8] for r in cells[1:-1]}, {self.rows[0]["initial"]})

    def test_inert_view_and_record_links(self):
        first = {"blocks": [], "summary": {}}
        second = {
            "blocks": [self.block],
            "summary": {"historical": gates.panel_totals([self.block])},
        }
        payload = publish.model(self.rows, self.scores, first, second)
        self.assertEqual(len(payload["blocks"]), 2)
        payload["note"] = "</script><h2>not markup</h2>"
        html = publish.render(payload)
        self.assertNotIn(payload["note"], html)
        self.assertIn("script-src 'sha256-", html)
        self.assertNotIn("{{SCRIPT}}", html)
        self.assertIn("RESPONSIBILITY.html", html)
        with self.assertRaises(ValueError):
            publish.render({"never": "C:/Users/Local/example"})
