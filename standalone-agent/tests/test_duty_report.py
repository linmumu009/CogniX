"""End-to-end auditing of the two real studies without new model requests."""
from __future__ import annotations
from collections import Counter, defaultdict
from functools import lru_cache
import json
import unittest

from checks.duty import campaign, ledger, summary
from checks.authority import campaign as transfer, ledger as other, clients
from checks.duty_review import costs, impact, roles, view, contrast, noise, path_shapes
from decision_agent.model import parse_json
from discovery.record import digest


@lru_cache(None)
def reader():
    return view.dataset()


class Accounting(unittest.TestCase):
    def test_duplicate_and_unreported_attempts(self):
        call = {
            "purpose": "forecast",
            "us": 12,
            "reply": {
                "error": "length",
                "total_tokens": 23,
                "input_tokens": 15,
                "output_tokens": 8,
            },
        }
        entry = {"calls": [call, call], "trial": {"key": "same"}}
        self.assertRaises(ValueError, costs.reconcile, [(entry, {})], {})
        b = costs.bill([call, {"reply": {"error": "transport"}, "us": 1}])
        self.assertEqual((b["requests"], b["unknown"], b["truncated_tokens"]), (2, 1, 23))

    def test_inert_proposal_data(self):
        v = {"example": "</script><img>\\' & \u2028 \u2029"}
        doc = view.render(v)
        payload = doc.split('type="application/json">', 1)[1].split("</script>", 1)[0]
        self.assertNotIn("<", payload)
        self.assertNotIn("&", payload)
        self.assertEqual(json.loads(payload), v)

    def test_complete_point_and_client_labels(self):
        self.assertEqual(set(view.NAMES), {t.name for t in campaign.schedule()})
        self.assertEqual(set(view.NATIVE), {t.name for t in transfer.schedule()})


@unittest.skipUnless(
    ledger.RECEIPTS.exists() and other.RECEIPTS.exists() and costs.FILE.exists(),
    "sealed report unavailable",
)
class PublishedReport(unittest.TestCase):
    def test_full_paid_coverage(self):
        payments = costs.evaluate()
        self.assertEqual(digest(payments), digest(parse_json(costs.FILE.read_text("utf8"))))
        rows = ledger.records() + other.records()
        attempts = [a for r in rows for a in r["calls"]]
        self.assertEqual(payments["total"], costs.bill(attempts))
        for r in rows:
            for call in r["calls"]:
                if "error" in call["reply"]:
                    self.assertNotIn("plan", call["reply"])

    def test_presentation_keeps_each_start(self):
        d = reader()
        self.assertEqual(len(d["samples"]), 48)
        self.assertEqual(len(d["scopes"]), 26)
        for p in summary.PANELS:
            starts = [r for r in d["samples"] if r["group"] == p and not r.get("excluded")]
            for a in campaign.ARMS:
                for field in (
                    "cells",
                    "tokens",
                    "good",
                    "veto",
                    "hold",
                    "false_veto",
                    "released_bad",
                    "requests",
                    "unknown",
                    "lost",
                    "gained",
                ):
                    count = sum(r["acts"][a][field] for r in starts)
                    self.assertEqual(count, d["main"][p][a].get(field, 0))
        for a in transfer.ARMS:
            n = Counter()
            for x in d["scopes"]:
                if x.get("excluded"):
                    continue
                self.assertEqual(len(x["roles"]), len(clients.PROFILES))
                for i, r in enumerate(x["roles"]):
                    n.update(
                        n=1,
                        good=int(r[a]["ok"]),
                        hold=int(not r[a]["outcome"]),
                        queries=r[a]["spent"],
                        false_veto=int(r["public"]["ok"] and r[a]["veto"]),
                    )
            for k, value in n.items():
                self.assertEqual(value, d["scores"][a][k])

    def test_all_fields_match_the_sealed_credits(self):
        d = reader()
        audits = impact.evaluate()
        self.assertEqual(audits["gate"], d["gate"])
        b = roles.evaluate()
        self.assertEqual(b["all"]["counts"], d["scores"])
        for k in ("main", "transfer"):
            v = costs.evaluate()[k]
            self.assertLessEqual(v["excluded"]["requests"], v["drafts"]["requests"])
        self.assertEqual(view.render(d), view.HTML.read_text("utf8"))

    def test_repeat_requests_and_identical_starting_bytes(self):
        observations = defaultdict(list)
        initial = {}
        for r in ledger.records():
            if r["arms"]:
                initial[r["trial"]["key"]] = r["start"]
            for call in r["calls"]:
                observations[call["debit"]["request"]].append((r["trial"]["key"], call))
        duplicates = [v for v in observations.values() if len(v) > 1]
        self.assertEqual(len(duplicates), 5)
        for group in duplicates:
            self.assertEqual(len({initial[k] for k, c in group}), 1)
        [(a, b)] = [g for g in duplicates if g[0][1]["purpose"].startswith("witness-")]
        self.assertEqual([a[0], b[0]], ["d007", "d044"])
        self.assertEqual([len(c["reply"]["plan"]["edits"]) for _, c in (a, b)], [0, 2])

    def test_extra_inputs_dont_erase_the_newline_miss(self):
        info = parse_json(contrast.FILE.read_text("utf8"))
        self.assertEqual(contrast.report(info["records"]), info["by_policy"])
        self.assertEqual(info["count"], sum(len(r["versions"]) for r in info["records"].values()))
        self.assertEqual(
            info["total"],
            sum(
                sum(v["stats"].values())
                for r in info["records"].values()
                for v in r["versions"].values()
            ),
        )
        start = next(r for r in reader()["samples"] if r["id"] == "d048")
        self.assertTrue(start["acts"]["local_guided"]["released_bad"])
        grid = start["acts"]["local_guided"]["grid"]
        self.assertEqual((grid["n"], grid["contradictions"], grid["missing"]), (24, 0, 0))
        self.assertFalse(grid["upstream"])
        self.assertEqual(grid["held"], 0)
        self.assertNotIn("d048", info["by_policy"]["paired"]["local_guided"]["flagged"])
        for item in reader()["samples"]:
            if item.get("excluded"):
                continue
            for action in item["acts"].values():
                if action["hold"]:
                    self.assertNotIn("grid", action)
                    continue
                grid = action["grid"]
                self.assertLessEqual(grid["contradictions"] + grid["missing"], grid["n"])
                self.assertEqual(action["good"], int(grid["upstream"] and not grid["held"]))

    def test_same_repair_cannot_redeem_unmeasured_assignments(self):
        pairs, _ = roles.data()
        info = parse_json(path_shapes.FILE.read_text("utf8"))
        expected = path_shapes.counterfactual(pairs, info["versions"])
        self.assertEqual(expected, info["after_repair"])
        self.assertEqual(expected["tree"]["changed"], {"u009": 8})
        self.assertEqual(expected["leaf"]["counts"]["good"], expected["tree"]["counts"]["good"])
        for v in info["versions"].values():
            self.assertEqual(sum(v["extra"]["counts"].values()), info["n"])
        self.assertEqual(info["versions"]["u009.replacement"]["extra"]["problems"], {"parent": 54})

    def test_response_faults_account_for_every_unresolved_original(self):
        x = parse_json(noise.FILE.read_text("utf8"))
        s = reader()["scores"]["ask2"]
        for k in ("good", "bad", "n", "false_veto"):
            self.assertEqual(x["reliable"]["trust"]["counts"][k], s[k])
        for k, r in x["zero_or_one"].items():
            d = r["counts"]
            self.assertEqual(d["n"], 7 * s["n"])
            self.assertEqual(d["unsettled_bad"] + d["false_clear"], d["missed"])
            if k.startswith(("both", "verified")):
                self.assertEqual(d["unsettled"], 0)
                self.assertEqual(d["bad"], 7 * s["bad"])
        self.assertEqual(x["zero_or_one"]["cautious6"]["counts"]["unsettled"], x["unavoidable"])


if __name__ == "__main__":
    unittest.main()
