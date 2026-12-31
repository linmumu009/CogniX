"""Tests of auxiliary diagnostics and finite limits, independent of payable data."""
from __future__ import annotations
from copy import deepcopy
from dataclasses import replace
import unittest

from checks.authority import campaign, clients, edits, evaluation
from checks.duty_review import (
    bounds,
    controlled,
    impact,
    legacy,
    neighbors,
    order,
    renew,
    roles,
    rules,
)
from checks.responsibility.campaign import debit
from decision_agent.model import parse_json
from discovery.record import digest
from scope_agent.decision import clarify


class Limits(unittest.TestCase):
    def test_three_mistaken_contracts(self):
        data = rules.evaluate()
        self.assertEqual(digest(data), digest(parse_json(rules.FILE.read_text("utf8"))))
        for k, r in data.items():
            a = r["tests"]
            self.assertFalse(a["recovered"]["direct"]["veto"])
            self.assertTrue(a["duplicated"]["direct"]["veto"])
            self.assertTrue(a["advisory"]["repeat"]["veto"])
            self.assertFalse(a["advisory"]["direct"]["veto"])
            self.assertEqual(a["both"]["direct"]["veto"], k == "pair")
            if k != "pair":
                self.assertEqual(a["both"]["direct"]["gaps"], [[[1], "disputed:result"]])
        self.assertFalse(data["pair"]["actual"]["exact"])
        self.assertTrue(data["pair"]["actual"]["result"])

    def test_historical_model_alarms_and_missing_timers(self):
        result = legacy.evaluate()
        self.assertEqual(digest(result), digest(parse_json(legacy.FILE.read_text("utf8"))))
        for k in ("h002.initial", "h009.initial", "h018.initial"):
            self.assertTrue(result[k]["scoped"]["repeat"]["veto"])
            self.assertFalse(result[k]["scoped"]["direct"]["veto"])
            self.assertEqual(result[k]["scoped"]["follow"]["veto"], k == "h009.initial")
            self.assertTrue(result[k]["expanded"]["follow"]["veto"])
        for k, veto in (("h015.initial", True), ("h015.fixed", False)):
            normal = result[k]["scoped"]["follow"]
            micro = result[k + ".micro"]["scoped"]["follow"]
            self.assertEqual(normal["gaps"], [[[1], "unmeasured"]])
            self.assertFalse(micro["gaps"])
            self.assertEqual(normal["veto"], veto)
            self.assertEqual(normal["proofs"], micro["proofs"])

    def test_ties_change_coverage_even_at_same_cost(self):
        a = parse_json(order.ORDER.read_text("utf8"))
        b = parse_json(neighbors.RESULT.read_text("utf8"))
        c = parse_json(controlled.FILE.read_text("utf8"))
        t = b["totals"]
        self.assertEqual(a["panels"]["greedy"]["24"]["total"], t["pair"]["hit"])
        self.assertEqual(b["order"], c["source"])
        self.assertGreater(t["pair"]["hit"], t["mixed"]["hit"])
        self.assertLess(t["pair"]["hit"], t["pair"]["n"])
        self.assertEqual(t["pair"]["inputs"], t["mixed"]["inputs"])
        for k, item in c.items():
            if k == "source":
                continue
            r = item["totals"]
            self.assertEqual(r["20"]["planned"], r["0"]["planned"])
            self.assertGreater(r["20"]["until_stop"], r["0"]["until_stop"])
            self.assertEqual(r["20"]["hit"] > r["0"]["hit"], k == "original")
        sample = "clock"
        m = order.get(sample).mandate
        domain = tuple(cell.point for cell in m.cells)
        look = controlled.pair_masks(domain)
        self.assertEqual(
            controlled.prioritize(domain[1:], domain[0], look, 24, 0),
            order.rank(m, domain[1:], True),
        )

    def test_worst_cost_and_ambiguity_with_one_wrong_reply(self):
        x = bounds.evaluate()
        self.assertEqual(digest(x), digest(parse_json(bounds.FILE.read_text("utf8"))))
        self.assertEqual(x["worst"], {"one": 2, "both": 3})
        self.assertEqual(sum(x["distances"].values()), 66)
        self.assertGreater(x["affected_field_sets"], 0)
        w = x["witness"]
        self.assertEqual(sum(a != b for a, b in zip(*w["answers"], strict=True)), 1)
        self.assertNotEqual(
            bool(set(w["fields"]) & set(clients.project(w["a"]))),
            bool(set(w["fields"]) & set(clients.project(w["b"]))),
        )

    def test_repair_queries_need_real_authority(self):
        c = clients.charter()
        consult = clients.contact(1)
        origin = clarify(c, {"silent": "e"}, "start", consult, 2)
        self.assertFalse(origin["veto"])
        self.assertRaises(ValueError, renew.continue_after, c, origin, {}, "repair", consult, 2)
        self.assertRaises(ValueError, renew.restrict, replace(c, complete=False), 1)
        self.assertRaises(ValueError, renew.restrict, c, 0)
        self.assertRaises(ValueError, renew.restrict, c, c.all + 1)

    def test_same_replacement_can_change_only_some_dispositions(self):
        t = campaign.Trial(1, "annotation", "control")

        def local(key, stage, n, q):
            self.assertEqual(stage, 1)
            return {
                "debit": debit(key, stage, n, q, "fixture"),
                "us": 1,
                "reply": {
                    "plan": {"source": edits.module("touch")[edits.MODULE]},
                    "input_tokens": 2,
                    "output_tokens": 2,
                    "total_tokens": 4,
                },
            }

        r, _ = campaign.run(t, local, "fixture")
        g = evaluation.replay((t, r))
        data = roles.impact(r, g["assessment"])
        baseline = data["counts"]["ask2"]
        self.assertEqual(baseline["false_veto"], 0)
        self.assertEqual(baseline["requests"], 6)
        self.assertEqual(baseline["good"], 6)
        for k, v in data["renew"].items():
            self.assertEqual(v["good"], 10)
            self.assertEqual(v["hold"], 2)
            self.assertEqual(v["accepted_extra"], 4)
            self.assertEqual(v["bad"], 0)
            self.assertEqual(v["queries"], 18)
            self.assertEqual(data["changed"][k], [6, 7, 9, 10])
        fake = deepcopy(r)
        fake["attempts"]["replacement"]["review"]["gaps"] = [[[1], "invented"]]
        self.assertRaises(ValueError, roles.impact, fake, g["assessment"])

    def test_prediction_support_is_separate_from_alert_count(self):
        a = {
            "different": True,
            "reproduced": True,
            "status": "required",
            "breach": True,
            "expected": 0,
            "required": 1,
        }
        role = {"veto": True, "inputs": 3}
        claims = [
            a,
            {**a, "different": False, "reproduced": False},
            {**a, "breach": False},
            {"different": True, "reproduced": True, "status": "unowned"},
        ]
        d = {
            "decisions": {
                "direct": {**role, "claims": claims, "vote": "keep"},
                "follow": role,
                "repeat": role,
                "red": role,
            }
        }
        result = impact.evidence(d)
        self.assertEqual(result["measured"], 4)
        self.assertEqual(result["alerts"], 3)
        for name in (
            "right_alert_wrong_target",
            "supported_difference",
            "agreed_breach",
            "satisfied_difference",
            "advisory_difference",
            "kept_with_proof",
        ):
            self.assertEqual(result[name], 1)
        d["decisions"]["direct"] = {**role, "veto": False, "claims": []}
        self.assertEqual(impact.evidence(d)["vote_not_asked"], 1)

    def test_gates_must_all_hold(self):
        ok = {"n": 32, "lost": 0, "good": 22, "tokens": 128000, "requests": 32}

        def assess(pair, fresh):
            def wrap(item):
                return {
                    "clean": {
                        "arms": {
                            "local_guided": item,
                            "public": {"good": 16},
                            "repeat": {"good": 20},
                        }
                    }
                }

            return impact.entrance({"paired": wrap(pair), "fresh": wrap(fresh)})

        self.assertTrue(all(all(p.values()) for p in assess(ok, ok).values()))
        for change in (
            {"unknown": 1},
            {"lost": 1},
            {"tokens": 128001},
            {"requests": 33},
            {"good": 15},
            {"n": 9},
        ):
            bad = {**ok, **change}
            self.assertFalse(any(all(p.values()) for p in assess(bad, bad).values()))
        self.assertFalse(assess({**ok, "good": 21}, ok)["paired"]["net"])


if __name__ == "__main__":
    unittest.main()
