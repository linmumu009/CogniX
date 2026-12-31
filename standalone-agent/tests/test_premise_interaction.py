"""Interventions are traceable to public observations. Attribution requires two revisions."""

from unittest import TestCase
from unittest.mock import patch

from checks.premises.tasks import obj, txt
from discovery.record import digest, encode
from premise_agent.bench import Bench, MODULE
from premise_agent.domain import Job, accepts, changes
from premise_interaction import interventions, verify_change, corners


class InteractionTests(TestCase):
    def setUp(self):
        self.spec = obj(token=txt(3), keep={"type": "boolean"})
        self.calls = [
            {"input": {"token": t, "keep": k}, "output": t + "|"}
            for t, k in (("v", False), ("xy", True))
        ]
        self.ref = 'module.exports = x => x.token + "|"'
        self.bad = 'module.exports = x => x.keep && x.token === "v|" ? x.token : x.token + "|"'
        runner = {MODULE: self.ref}
        authority = digest(["return-and-preserve-argument-v1", self.spec, self.ref, runner])
        self.job = Job("suffix", self.spec, self.calls, self.ref, authority)
        self.bench = Bench(self.job, runner)

    def test_exactly_two_independent_edits(self):
        sets = interventions(self.job)
        keys = list(map(encode, self.job.points()))
        for group in sets.values():
            keys.extend(encode(z["input"]) for z in group)
        self.assertEqual(len(keys), len(set(keys)))
        self.assertEqual(len(sets["both"]), 5)
        for sample in sets["both"]:
            a, b, c, d = corners(self.job, sample)
            self.assertTrue(all(accepts(self.spec, x) for x in (a, b, c, d)))
            self.assertEqual(changes(a, d), [("keep",), ("token",)])
            self.assertEqual(changes(a, b), changes(c, d))
            self.assertEqual(changes(a, c), changes(b, d))
        with self.assertRaises(ValueError):
            interventions(self.job, max_pairs=1)
        self.assertEqual(sets, interventions(self.job))

    def test_before_after_and_conflicting_readings(self):
        z = next(x for x in interventions(self.job)["both"] if x["input"]["token"] == "v|")

        def first(src):
            return self.bench.read(src, [z["input"]], "primary")[0]

        fail, good = first(self.bad), first(self.ref)
        proof = self.bench.certify(self.bad, z["control"], fail)

        def check(previous, initial, p=proof, choice=z):
            return verify_change(self.bench, previous, self.bad, choice, initial, p)

        trace = check(self.ref, good)
        self.assertEqual(trace["status"], "introduced")
        self.assertTrue(trace["isolated"])
        self.assertEqual(check(self.bad, fail)["status"], "persistent")
        self.assertIsNone(check(self.bad, good))
        self.assertIsNone(check(self.ref, good, {**proof, "certificate": "changed"}))
        self.assertIsNone(check(self.ref, good, choice={**z, "only_swap": z["input"]}))
        with patch.object(
            Bench, "read", side_effect=[trace["before"], trace["after"], trace["after"]]
        ):
            self.assertIsNone(check(self.ref, good))
