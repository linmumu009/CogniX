"""Research safeguards. These tests make no model call."""

from __future__ import annotations
from copy import deepcopy
from dataclasses import replace
from unittest import TestCase
from unittest.mock import patch

from checks.premises import tasks, campaign, downstream
from checks.premises.pairs import controlled
from discovery.record import digest, encode
from premise_agent import domain, search, propose, review
from premise_agent.bench import Bench, compare, program


def arithmetic():
    spec = tasks.obj(a=tasks.SMALL, b=tasks.SMALL)
    calls = [{"input": {"a": i, "b": i}, "output": 2 * i} for i in range(6)]
    original = "module.exports = x=>x.a+x.b;"
    return domain.Job("sum", spec, calls, original, "owner")


class Discovery(TestCase):
    def test_input_type_and_scope(self):
        self.assertFalse(domain.accepts(tasks.SMALL, True))
        self.assertFalse(domain.accepts(tasks.pick(1), True))
        self.assertFalse(domain.accepts(tasks.BOOL, 1))
        self.assertFalse(domain.accepts(tasks.txt(3), "\ud800"))
        self.assertFalse(domain.accepts(tasks.txt(3), "abcd"))
        self.assertFalse(domain.accepts(arithmetic().spec, {"a": 1, "b": 1, "c": 1}))
        self.assertFalse(domain.accepts(tasks.obj(a=tasks.SMALL), {}))
        self.assertTrue(domain.accepts(tasks.obj(**{"a?": tasks.SMALL}), {}))

    def test_masks_and_snapshots(self):
        j = arithmetic()
        with self.assertRaises(ValueError):
            replace(j, calls=j.calls * 2)
        self.assertNotEqual(replace(j, authority="other").binding(), j.binding())
        self.assertFalse(domain.accepts(j.spec, {"a": None, "b": 1}))

    def test_intervention(self):
        a = {"x": {"f": 1, "z": [1]}, "b": [1, 3]}
        b = {"x": {"f": 3, "y": True}, "b": [1, 2]}
        for p in domain.changes(a, b):
            b = domain.restore_one(a, b, p)
        self.assertEqual(a, b)
        self.assertEqual(domain.path_text(("name/one~two", 1)), "/name~1one~0two/1")

    def test_conditional_relation_disappears_when_disconfirmed(self):
        j = arithmetic()
        s = search.Search(j, j.legacy, "return x.a*2")
        self.assertIn(["equal", "value(/a)", "value(/b)"], [r.describe() for r in s.rules])
        self.assertIn(["equal", "value(/a)", "value(/b)"], s.choose("local", 1)[0]["split"])
        s2 = search.Search(j, j.legacy, "return x.a*2", [{"a": 1, "b": 0}])
        self.assertNotIn(["equal", "value(/a)", "value(/b)"], [r.describe() for r in s2.rules])

    def test_no_repeat_and_same_support(self):
        for k in tasks.PORTS:
            j = tasks.get(k)
            saved = encode(j.points())
            s = search.Search(j, j.legacy, "return 1")
            allowed = set()
            for _, _, z, _ in search.pool(j):
                self.assertTrue(domain.accepts(j.spec, z))
                allowed.add(encode(z))
            for kind in ("local", "fixed"):
                tested = s.choose(kind, 6)
                self.assertEqual(tested, s.choose(kind, 6))
                keys = {encode(x["input"]) for x in tested}
                self.assertEqual(len(keys), 6)
                self.assertTrue(keys <= allowed)
                self.assertFalse(keys.intersection(s.skip))
            self.assertEqual(saved, encode(j.points()))

    def test_untrusted_suggestions(self):
        j = arithmetic()
        s = search.Search(j, j.legacy, "return 1\nreturn x.b")
        good = {
            "input": '{"a":1,"b":3}',
            "premise": "Fields need not agree.",
            "control": 1,
            "line": 2,
        }
        bad = [
            dict(good, line=0),
            dict(good, line=True),
            dict(good, input='{"a":3,"b":3}'),
            dict(good, input='{"a":1,"b":1,"a":2}'),
            dict(good, input='{"a":1,"b":true}'),
        ]
        accepted, rejected = propose.proposals(s, {"plan": {"probes": [*bad, good]}})
        self.assertEqual(len(accepted), 1)
        self.assertEqual(len(rejected), 5)
        self.assertEqual(accepted[0]["edits"], ["/b"])
        self.assertFalse(propose.proposals(s, {"plan": {"probes": [good] * 7}})[0])
        self.assertFalse(propose.proposals(s, {"error": "transport"})[0])

    def test_refuse_edited_or_unsupported_code(self):
        for body in ["require('fs')", "const p=fetch('url');", "only", "old code version"]:
            self.assertIsNone(propose.apply("old code version", {"plan": {"source": body}})[0])
        self.assertIsNone(propose.apply("x", {"error": "incomplete"})[0])

    def test_public_prompt(self):
        j = replace(arithmetic(), authority="hidden-reference-digest")
        with patch.object(downstream, "inputs", side_effect=AssertionError):
            calls = [propose.port(j), propose.scout(j, j.legacy, "return 123", [])]
            for q in calls:
                self.assertNotIn(j.authority, encode(q))
                self.assertNotIn("paired-b", encode(q))
        self.assertNotIn("globalThis", program({"v": "global\\u0054his"}))

    def test_absent_and_false(self):
        self.assertNotEqual(search.features({"a": False}), search.features({}))
        self.assertNotEqual(search.features({"a": False}), search.features({"a": 0}))
        self.assertNotEqual(search.features({"a": None}), search.features({"a": 0}))

    def test_no_instrument_veto(self):
        correct = {"value": {"output": 1}}
        self.assertEqual(compare(correct, {"error": "limit"}), "unknown")
        self.assertEqual(compare({"error": "exception"}, correct), "unknown")
        self.assertEqual(compare(correct, {"value": {"output": True}}), "different")
        self.assertEqual(compare(correct, {"value": {"fault": "throw"}}), "different")

    def test_prior_approval_does_not_transfer(self):
        b = campaign.bench_for("radius")
        for bad in (
            replace(b, spec_runner={"run.js": "return 0"}),
            replace(b, job=replace(b.job, authority="fake")),
        ):
            with self.assertRaises(ValueError):
                bad.check()
        self.assertIsInstance(b, Bench)

    def test_no_unauthorized_repair(self):
        b = campaign.bench_for("radius")
        r = {"policy": "joint", "proof": None}

        def no(_):
            self.fail("called model")

        d, u = review.deliver(b, "", r, no, no)
        self.assertEqual(d["release"], "keep")
        self.assertIsNone(u)

    def test_whole_review_and_failed_repair(self):
        b = campaign.bench_for("radius")
        code = controlled("radius", True)

        def no(_):
            self.fail("called model")

        r = review.investigate(b, b.job.legacy, code, [], no, ("joint",))["joint"]
        self.assertTrue(r["proof"])
        self.assertFalse(r["consulted"])
        self.assertEqual(len(r["selected"]), 3)
        d, _ = review.deliver(b, code, r, lambda q: {"error": "incomplete"}, no)
        self.assertEqual(d["release"], "hold")
        d, _ = review.deliver(
            b, code, r, lambda q: {"plan": {"source": "module.exports=x=>null"}}, no
        )
        self.assertEqual(d["reason"], "acceptance")
        forged = deepcopy(r)
        forged["proof"]["control"]["state"] = "unknown"
        forged["proof"]["certificate"] = digest(
            {k: v for k, v in forged["proof"].items() if k != "certificate"}
        )
        with self.assertRaises(ValueError):
            review.deliver(b, code, forged, no, no)
        with self.assertRaises(ValueError):
            review.deliver(b, code + " ", r, no, no)

    def test_instrumentation_and_witness_consistency(self):
        b = campaign.bench_for("lookup")
        code = controlled("lookup", False)
        reading = b.green(code)
        self.assertTrue(all(x["state"] == "same" for x in reading))
        with self.assertRaises(ValueError):
            b.certify(code, 0, reading[-1])
        changed = deepcopy(b.job.calls)
        changed[0]["output"] = "unexpected"
        with self.assertRaises(ValueError):
            replace(b, job=replace(b.job, calls=changed)).green(code)

    def test_schedule_population(self):
        tasks_planned = campaign.schedule()
        self.assertEqual(len(tasks_planned), 40)
        self.assertEqual(len({t.key for t in tasks_planned}), 40)
        self.assertEqual(sum(t.origin == "live" for t in tasks_planned), 16)
        for key in tasks.PORTS:
            points = downstream.inputs(key)
            self.assertEqual(96, len(set(map(encode, points))))
            self.assertFalse(
                set(map(encode, points)).intersection(map(encode, tasks.PORTS[key].inputs))
            )

    def test_unique_calls(self):
        n = []

        def ask(k, s, i, q):
            n.append(s)
            return {
                "debit": campaign.debit(k, s, i, q, "demo"),
                "reply": {"error": "format"},
                "us": 0,
            }

        c = campaign.Calls("mock", "demo", ask)
        q = propose.port(arithmetic())
        self.assertEqual(c.send("one", "port")(q), c.send("two", "port")(q))
        self.assertEqual(n, [0])
        with self.assertRaises(ValueError):
            c.send("one", "port")(q)
        self.assertEqual(c.uses, {"one": 0, "two": 0})
