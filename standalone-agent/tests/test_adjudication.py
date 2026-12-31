"""No desktop, live credentials or scoring fixtures required."""
from __future__ import annotations
import copy
import unittest
from adjudication.mandate import Rule, Mandate, next_points
from adjudication.proposals import claims
from adjudication.review import POLICIES, Review, authenticate
from adjudication.release import correction_evidence, disposition
from discovery.record import digest


def contract(*, rules=None, epoch="1", width=5, scope="trusted"):
    must = Rule("caller", "must", lambda v: {"result": v[0] + v[1]})
    return Mandate.issue(
        "Return a+b.",
        {"a": list(range(width)), "b": list(range(4))},
        ("result", "detail"),
        (must,) if rules is None else rules,
        scope,
        epoch,
    )


def signal(point=(1, 1), expect="2", field="result", vote="keep"):
    return {
        "recommend": vote,
        "reason": "read job",
        "experiments": [
            {"indices": list(point), "field": field, "expected": expect, "reason": "consumer"}
        ],
    }


def sensor(faults=None, *, drop=None, static=False, reverse=False):
    faults = {} if faults is None else faults

    def measure(stage, points):
        out = []
        for p in points:
            if stage == drop:
                out.append({"error": "limit"})
            elif stage == "disable" and not static:
                out.append({"value": {"missing_module": "disabled"}})
            else:
                x = faults.get(p, sum(p))
                out.append({"value": {"result": x, "detail": stage == "replicate" and reverse}})
        return out

    return measure


def judge(m, read, s=None, policy="follow"):
    return Review(m, "green", read, lambda: s if s is not None else signal()).run(policy)


class Decisions(unittest.TestCase):
    def test_different_is_not_binding(self):
        m = contract()
        for s in [signal(expect="3", vote="block"), signal(expect="true", field="detail")]:
            self.assertTrue(judge(m, sensor(), s, "repeat")["veto"])
            for a in ("red", "direct", "follow", "local", "sweep"):
                d = judge(m, sensor(), s, a)
                self.assertFalse(d["veto"])
                self.assertEqual(d["proofs"], [])
            c = judge(m, sensor(), s, "red")["claims"][0]
            self.assertTrue(c["reproduced"])
        self.assertEqual(c["status"], "unowned")

    def test_keep_with_a_self_consistent_error(self):
        read = sensor({(1, 1): 3})
        m = contract()
        s = signal(expect="3")
        for a in ("red", "vote", "repeat"):
            self.assertFalse(judge(m, read, s, a)["veto"])
        d = judge(m, read, s, "direct")
        self.assertTrue(d["veto"])
        self.assertEqual(d["proofs"][0]["actual"], 3)
        self.assertFalse(d["claims"][0]["different"])

    def test_more_evidence_and_when_to_stop(self):
        m = contract()
        s = signal(expect="3")
        read = sensor({(2, 2): 7})
        self.assertFalse(judge(m, read, s, "direct")["veto"])
        d = judge(m, read, s)
        self.assertTrue(d["veto"])
        self.assertEqual(d["proofs"][0]["point"], [2, 2])
        self.assertEqual(d["inputs"], 6)
        self.assertFalse(judge(m, read, s, "select")["invited"])
        self.assertFalse(judge(m, sensor(), s, "select")["invited"])
        self.assertTrue(judge(contract(width=9), sensor(), s, "select")["invited"])
        d = judge(m, sensor(), s)
        self.assertEqual(d["stop"], "budget")
        self.assertGreater(d["residual"], 0)
        d = judge(m, sensor(), s, "sweep")
        self.assertEqual(d["residual"], 0)
        self.assertEqual(d["stop"], "grid_complete")

    def test_withdraw_conflict_and_nonbinding_opinion(self):
        a = Rule("owner", "must", lambda v: {"result": sum(v)})
        b = Rule("second", "must", lambda v: {"result": sum(v) + (v == (1, 1))})
        opinion = Rule("assertion", "advice", lambda v: {"result": 7})
        read = sensor({(1, 1): 3})
        self.assertTrue(judge(contract(rules=(a, opinion)), read)["veto"])
        contested = contract(rules=(a, b))
        d = judge(contested, read)
        self.assertFalse(d["veto"])
        self.assertIn([[1, 1], "disputed:result"], d["gaps"])
        self.assertEqual(contract(rules=(opinion,)).cells[0].state("result"), "advisory")
        for rules in ((), (opinion,)):
            d = judge(contract(rules=rules), read)
            self.assertFalse(d["veto"])
            self.assertFalse(d["invited"])

    def test_no_proof_from_gaps_or_instability(self):
        fault = {(1, 1): 3}
        for read in (
            sensor(fault, drop="control"),
            sensor(fault, drop="replicate"),
            sensor(fault, drop="disable"),
            sensor(fault, drop="inspect"),
            sensor(fault, reverse=True),
            sensor(fault, static=True),
            sensor({(0, 0): 55}),
        ):
            d = judge(contract(), read)
            self.assertFalse(d["veto"])
            self.assertTrue(d["gaps"])
        bad = (
            lambda stage, pts: [{"error": "exception"}] * len(pts)
            if stage == "disable"
            else sensor(fault)(stage, pts)
        )
        self.assertFalse(judge(contract(), bad)["veto"])
        self.assertRaises(ValueError, judge, contract(), lambda *_: [])

    def test_untrusted_predictions_never_extend_authority(self):
        m = contract()
        for s in [
            signal(point=(0, 0)),
            signal(point=(-1, 0)),
            signal(point=(True, 1)),
            signal(expect="NaN"),
            signal(expect='{"x":1,"x":2}'),
            signal(field="right"),
            {**signal(), "policy": "must"},
            signal(expect="undefined"),
            {"recommend": "block"},
            signal(point=(5, 0)),
        ]:
            self.assertFalse(claims(m, s)[1])
            self.assertFalse(judge(m, sensor(), s, "direct")["veto"])
        self.assertTrue(judge(m, sensor({(1, 1): True}), signal(expect="1"))["veto"])
        self.assertFalse(judge(m, sensor(), {}, "direct")["veto"])
        self.assertTrue(judge(m, sensor({(1, 1): 5}), {}, "follow")["veto"])
        self.assertRaises(ValueError, contract, width=300)

    def test_determinism_binding_and_revocation(self):
        m = contract()
        d = judge(m, sensor({(1, 1): 3}))
        self.assertTrue(authenticate(m, "green", signal(), d))
        self.assertEqual(
            correction_evidence(m, "green", signal(), d, "values")["input"], {"a": 1, "b": 1}
        )
        for edit in ("veto", "stop", "proofs", "covered", "events", "binding"):
            bad = copy.deepcopy(d)
            bad[edit] = [] if isinstance(d[edit], list) else False
            self.assertRaises(ValueError, authenticate, m, "green", signal(), bad)
        for other in (contract(scope="changed"), contract(epoch="2"), contract(width=6)):
            self.assertRaises(ValueError, authenticate, other, "green", signal(), d)
        self.assertRaises(ValueError, authenticate, m, "another", signal(), d)
        self.assertRaises(ValueError, authenticate, m, "green", signal(expect="3"), d)
        a = Review(m, "green", sensor(), lambda: signal())
        a.run("direct")
        self.assertRaises(ValueError, a.run, "follow")

    def test_no_repair_until_granted_and_retest_all(self):
        m = contract()
        d = judge(m, sensor({(2, 2): 6}))
        ok = {"accept": "pass"}

        def finish(see, accept=ok):
            return disposition(
                m, "green", signal(), d, replacement="new", public=accept, observe=see
            )

        self.assertEqual(finish(sensor())["delivered"], "new")
        self.assertEqual(finish(sensor({(1, 1): 3}))["reason"], "failed_recheck")
        self.assertEqual(finish(sensor({(2, 2): 6}))["reason"], "failed_recheck")
        self.assertEqual(finish(sensor(drop="verify_again"))["reason"], "unstable_recheck")
        self.assertEqual(finish(sensor(), {"accept": "mismatch"})["outcome"], "hold")
        self.assertEqual(disposition(m, "green", signal(), d)["outcome"], "hold")
        d = judge(m, sensor())
        self.assertRaises(ValueError, finish, sensor())
        self.assertEqual(disposition(m, "green", signal(), d)["delivered"], "green")

    def test_budget_and_signal_independence(self):
        m = contract()
        self.assertEqual(next_points(m, {(0, 0)}, set(), 2), [(1, 1), (2, 2)])
        for policy in POLICIES:
            d = judge(m, sensor(), policy=policy)
            self.assertLessEqual(d["inputs"], len(m.cells))
            self.assertEqual(d["cells"], sum(len(e["points"]) for e in d["events"]))
            self.assertEqual(digest(d), digest(judge(m, sensor(), policy=policy)))
            self.assertFalse(d["veto"])
