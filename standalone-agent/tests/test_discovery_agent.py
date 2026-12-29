"""Interactive evidence, deployment, intervention value and recovery."""

from __future__ import annotations

from copy import deepcopy
from fractions import Fraction
from random import Random
from unittest import TestCase

from checks.discovery.bellman import exhaustive
from checks.discovery.calibration import automatic
from checks.discovery.oracle import checked
from checks.discovery.suspicion import cases, evaluate, prior, scaled, stable
from checks.discovery.worlds import project
from discovery.agent import Agent
from discovery.campaign import Campaign
from discovery.experience import Experience
from discovery.operate import operate
from discovery.record import Data
from .test_discovery import ADJ, both


class Proposal:
    def ask(self, task, ticket, rows):
        return {"proposals": [ADJ]}


def job(i: int = 1, fund: bool = True) -> Data:
    return project(Random(i), "same", funded=fund, count=12)


class AuditTests(TestCase):
    def setUp(self):
        self.study = prior()
        self.task, self.j = next(cases(19))
        self.high = scaled(self.task, 12)

    def test_price_alone_can_reverse_an_action(self):
        cheap = evaluate(self.study, self.task, stable)
        costly = evaluate(self.study, self.high, stable)
        self.assertEqual(cheap["proof"], costly["proof"])
        self.assertEqual(cheap["paid"], 0)
        self.assertGreater(costly["paid"], 0)
        self.assertEqual(Fraction(*costly["gain"]), Fraction(113, 43))

    def test_audit_can_discover_an_unexpected_change(self):
        def drift(x):
            return stable(x) ^ int(x[self.j])

        response = evaluate(self.study, self.high, drift, replay=True)
        control = evaluate(self.study, self.high, drift, "never")
        self.assertTrue(response["early"])
        self.assertTrue(response["retired"])
        self.assertFalse(control["early"])
        self.assertLess(response["cost"], control["cost"])

    def test_stop_when_no_point_or_no_permit(self):
        controls: list[Data] = [{"queue": []}, {"audit": []}, {"budget": 0}, {"hazard": [1, 1000]}]
        for spec in controls:
            self.assertEqual(evaluate(self.study, {**self.high, **spec}, stable)["paid"], 0)

    def test_detail_orders_cannot_improve_with_audit(self):
        c = deepcopy(self.high)
        for t in c["queue"]:
            t["goal"] = "detail"
        a = Campaign(self.study, c)
        a.receive({"ticket": a.decide()["ticket"], "value": 1})
        self.assertEqual(a.decide()["audit"]["reason"], "no_gain")

    def test_budget_and_permissions_precede_research(self):
        for block in (False, True):
            j = job()
            t = j["work"]["queue"][-1]
            if block:
                t["blocked"] = [t["items"][-1]["id"]]
            else:
                t["budget"] -= 1
            s = Agent().begin(j)
            out = operate(s, lambda *args: self.fail("spent before authorization"), Proposal())
            self.assertEqual((out["status"], out["study_cost"]), ("blocked", 0))

    def test_bad_policy_and_grant(self):
        invalid: list[Data] = [
            {"budget": True},
            {"hazard": [1, 1]},
            {"hazard": [False, 4]},
            {"audit": ["absent"]},
            {"queue": [self.task["present"]]},
            {"queue": self.task["queue"] * 3},
        ]
        for kw in invalid:
            with self.assertRaises(ValueError):
                Campaign(self.study, {**self.task, **kw})

    def test_illegal_receipt_cannot_change_delivered_proof(self):
        c = Campaign(self.study, self.high)
        c.receive({"ticket": c.decide()["ticket"], "value": 1})
        q = c.decide()
        self.assertEqual(q["status"], "audit")
        with self.assertRaises(ValueError):
            c.receive({"ticket": q["ticket"], "value": True})
        self.assertEqual(c.decide(), q)
        c.receive(
            {
                "ticket": q["ticket"],
                "value": 1 - stable(c.present.words[c.present.ids.index(q["item"])]),
            }
        )
        state = c.decide()
        self.assertEqual(q["delivery"], state["delivery"])
        self.assertEqual(state["audit"]["status"], "withdrawn")
        self.assertFalse(any(t["use"] for t in state["assignments"]))

    def test_brute_force(self):
        r = exhaustive(19, 2)
        self.assertEqual(r["tariffs"], 15472)
        self.assertGreater(r["states"], r["problems"])

    def test_missing_explanation_does_not_manufacture_a_posterior(self):
        prior = Experience()
        miss = prior.revise({"original": False, "alternatives": 15, "remaining": 0})
        self.assertEqual(prior.weights, miss.weights)
        self.assertEqual(miss.missed, 1)
        quiet = miss.revise({"original": True, "alternatives": 15, "remaining": 15})
        self.assertEqual(quiet, miss)
        a = miss.revise({"original": True, "alternatives": 15, "remaining": 4})
        b = miss.revise({"original": False, "alternatives": 15, "remaining": 3})
        self.assertLess(a.hazard(), prior.hazard())
        self.assertGreater(b.hazard(), prior.hazard())


class SessionTests(TestCase):
    def test_resume_before_every_action_including_dispatch(self):
        a = Agent()
        t = job()
        original = t["work"]["present"]["scope"]
        s = a.begin(t)
        out = operate(s, lambda kind, scope, key, x: both(x), Proposal())
        self.assertEqual(out["study_calls"], 1)
        for n, step in enumerate(out["history"]):
            restored = Agent.load(a.export()).begin(t, out["receipts"][:n])
            self.assertEqual(restored.decide(), step)
            restored.receive(out["receipts"][n])
        a.commit(s)
        self.assertEqual(a.export()["events"][0]["brief"]["work"]["present"]["scope"], original)
        self.assertEqual(a.version, Agent.load(a.export()).version)

    def test_third_party_proposal_never_changes_threshold(self):
        out = checked(Agent(), job(), both, Proposal())
        self.assertGreater(out["delivery_spent"], 0)
        self.assertEqual(
            out["total"], out["delivery_spent"] + out["study_cost"] + out["audit_spent"]
        )

    def test_changed_limit_breaks_replay(self):
        task = job()
        a = Agent()
        s = a.begin(task)
        q = s.decide()
        r = {"ticket": q["ticket"], "values": [both(x) for x in q["inputs"]]}
        task["study"]["budget"] += 1
        with self.assertRaises(ValueError):
            a.begin(task, [r])
        s.receive(r)
        self.assertEqual(s.decide()["status"], "propose")

    def test_invalid_dispatch_prefix_is_atomic(self):
        t = job(1, False)
        a = Agent()
        out = operate(a.begin(t), lambda kind, scope, key, x: stable(x))
        prefix = out["receipts"][-1]
        s = a.begin(t, out["receipts"][:-1])
        self.assertEqual(s.decide()["status"], "dispatch")
        before = s.decide()
        for invalid in (
            [],
            prefix["prefixes"][:-1],
            [[]] * 11,
            [*prefix["prefixes"][:-1], prefix["prefixes"][-1] + [0]],
        ):
            with self.assertRaises(ValueError):
                s.receive({**prefix, "prefixes": invalid})
            self.assertEqual(s.decide(), before)
        s.receive(prefix)
        self.assertEqual(s.result(), out)

    def test_forged_or_out_of_order_history(self):
        a = Agent()
        checked(a, job(), stable)
        for mode in ("tip", "order", "label", "claim"):
            record = a.export()
            row = record["events"][0]
            if mode == "tip":
                record["tip"] = "0" * 64
            elif mode == "order":
                row["receipts"].reverse()
            elif mode == "label":
                row["receipts"][0]["values"][0] ^= 1
            else:
                row["tested"] = {"table": [0, 1]}
            with self.assertRaises(ValueError):
                Agent.load(record)

    def test_invalidation_and_concurrent_sessions(self):
        a = Agent()
        t = job()
        first = a.begin(t)
        other = a.begin(job(2))
        operate(first, lambda kind, scope, key, x: stable(x))
        a.commit(first)
        for op in (other.decide, lambda: a.commit(first), lambda: a.begin(t)):
            with self.assertRaises(ValueError):
                op()
        before = a.begin(job(2, False))
        self.assertTrue(before.result()["tested"])
        a.invalidate(t["work"]["queue"][0]["scope"])
        with self.assertRaises(ValueError):
            before.decide()
        after = Agent.load(a.export()).begin(job(2, False)).result()
        self.assertFalse(after["tested"])
        self.assertEqual(after["risk"]["updates"], 0)

    def test_reversal_requires_fresh_measurements(self):
        a = Agent()
        checked(a, job(), both, Proposal())

        def reverse(x):
            return 1 - both(x)

        r = checked(a, job(3, False), reverse)
        self.assertTrue(r["retired"])
        self.assertFalse(checked(a, job(4, False), reverse)["tested"])
        t = job(5)
        t["study"]["calls"] = 0
        learned = checked(a, t, reverse)
        self.assertEqual(learned["origin"], ["library"])
        self.assertEqual(learned["tested"]["table"], [1, 0])
        self.assertGreater(learned["study_cost"], 0)

    def test_no_live_model_without_authorization(self):
        a = Agent()
        s = a.begin(job())
        with self.assertRaisesRegex(ValueError, "authorized"):
            operate(s, lambda kind, scope, key, x: both(x))
        self.assertEqual(s.decide()["status"], "propose")
        self.assertEqual(a.export()["events"], [])

    def test_hazard_learned_only_for_its_criterion(self):
        a = Agent()
        t, _ = next(cases(1))
        checked(a, automatic(t, fund=True), stable)
        new = job(3, False)
        self.assertEqual(a.begin(new).result()["risk"]["updates"], 1)
        for t in [new["work"]["present"], *new["work"]["queue"]]:
            t["criterion"] = "different"
        fresh = a.begin(new).result()
        self.assertEqual(fresh["risk"]["updates"], 0)
        self.assertIsNone(fresh["tested"])

    def test_cheap_or_unvarying_work(self):
        t = job()
        t["work"]["queue"] = []
        self.assertEqual(Agent().begin(t).result()["study_reason"], "low_value")
        for row in t["work"]["present"]["items"]:
            row["x"] = "0" * len(row["x"])
        out = checked(Agent(), t, both)
        self.assertEqual(out["opportunity_ceiling"], 0)
        self.assertEqual(out["study_calls"], 0)
