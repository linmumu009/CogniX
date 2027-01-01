"""Execute real candidate JS in the isolated guest. No desktop or network."""
from dataclasses import replace
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from discovery.record import load
from engineering.bridge import Book
from model_agent.__main__ import from_file
from model_agent.loop import Agent
from model_agent.protocol import validate

HERE = Path(__file__).resolve().parents[1] / "model_agent"
PROBE, FIX = load(HERE / "example-turns.json")


class LoopTests(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.folder = self.root / "one"
        self.c, self.allow, self.lookup = from_file(load(HERE / "example.json"))

    def events(self, key):
        return [r for line in (self.folder / "steps.jsonl").read_text("utf8").splitlines()
                if (r := json.loads(line))["event"] == key]

    def execute(self, *plans, lookup=None, cut=""):
        decisions = iter(plans)
        agent = Agent(self.c, self.allow, lookup or self.lookup, self.folder)
        return agent.run(lambda q: {"plan": next(decisions)}, len(plans), cut=cut)

    def test_model_corrects_from_real_receipt(self):
        def decide(q):
            message = q["input"][0]["content"]
            if not self.events("receipt"):
                self.assertNotIn("a:b", message)
                return {"plan": PROBE}
            self.assertIn('"status":"counterexample"', message)
            self.assertIn('"contract":"a:b","legacy":"a::b"', message)
            return {"plan": FIX}

        def observe(name, x):
            self.assertTrue(self.events("predict"))
            self.assertTrue(self.events("reserve"))
            return self.lookup(name, x)

        result = Agent(self.c, self.allow, observe, self.folder).run(decide, 3)
        self.assertTrue(result["submitted"])
        self.assertEqual((result["turns"], result["spent"], result["lookups"]), (2, 3, 9))
        self.assertEqual(len(result["evidence"]), 2)
        self.assertIn(FIX["body"], (self.folder / "src-copy/port.js").read_text())
        self.assertEqual(result, load(self.folder / "result.json"))

    def test_mandatory_peer_conflict_stops_even_on_delivery(self):
        self.c = replace(self.c, required=("legacy", "contract"))
        r = self.execute(FIX)
        self.assertEqual((r["reason"], r["lookups"]), ("authority_conflict", 6))
        self.assertFalse((self.folder / "src-copy").exists())

    def test_refuted_primary_cannot_hide_behind_correct_alternative(self):
        r = self.execute(PROBE, dict(FIX, inputs=[], body="", alternative=FIX["body"]))
        self.assertFalse(r["submitted"])
        checks = self.events("receipt")[-1]["candidates"]
        self.assertEqual(checks[0]["failures"][0]["input"]["s"], "A::B")
        self.assertFalse(checks[1]["failures"])

    def test_extra_fields_and_public_or_illegal_inputs_cannot_spend(self):
        plans = [dict(FIX, **k) for k in ({"required": []}, {"inputs": [""]},
                                          {"inputs": ["not on menu"]}, {"compare": 1})]
        r = self.execute(*plans)
        self.assertFalse(r["submitted"])
        self.assertEqual(r["lookups"], 0)
        self.assertEqual(len(self.events("predict")), 0)

    def test_reserve_entire_experiment_before_first_read(self):
        r = self.execute(dict(PROBE, inputs=["A::B", "Y:::Z"]))
        self.assertEqual(r["spent"], 0)
        self.assertEqual(self.events("receipt")[0]["needed"], 4)

    def test_novelty_and_minimum(self):
        r = self.execute(dict(FIX, inputs=[]), PROBE, PROBE, dict(FIX, inputs=["A::B"]))
        self.assertTrue(r["submitted"])
        self.assertEqual(r["spent"], 2)
        self.assertEqual([e["status"] for e in self.events("receipt")],
                         ["missing_required_probes", "counterexample", "no_new_evidence", "ready"])

    def test_unstable_and_failed_control_and_version_change(self):
        version = self.c.sources["contract"]
        for reason, values in [
            ("unstable_source", [(version, "a"), (version, "a"), (version, "b")]),
            ("failed_control", [(version, "a"), (version, "b"), (version, "a")]),
            ("source_changed", [(version, "a"), ("v2", "a")]),
        ]:
            self.folder = self.root / reason
            items = iter(values)
            r = self.execute(FIX, lookup=lambda *a: next(items))
            self.assertEqual(r["reason"], reason)
            self.assertFalse(r["submitted"])

    def test_contract_mutation_invalidates_evidence(self):
        def lookup(name, x):
            self.c.sources["legacy"] = "changed"
            return self.lookup(name, x)

        self.assertEqual(self.execute(FIX, lookup=lookup)["reason"], "contract_changed")

    def test_stable_wrong_source_is_still_a_limit(self):
        def wrong(name, x):
            return self.c.sources[name], x["s"].strip().lower()
        r = self.execute(dict(PROBE, compare=False, op="deliver"), lookup=wrong)
        self.assertTrue(r["submitted"])
        self.assertNotEqual(self.lookup("contract", {"s": "A::B"})[1], r["evidence"][0]["output"])

    def test_bad_syntax_can_be_repaired(self):
        r = self.execute(dict(FIX, body="return (;"), FIX)
        self.assertTrue(r["submitted"])
        self.assertEqual(r["spent"], 1)
        self.assertEqual(self.events("receipt")[0]["status"], "counterexample")

    def test_defer_has_no_actions(self):
        defer = dict(FIX, op="defer", body="", inputs=[])
        self.assertTrue(validate(dict(defer, compare=True)))
        r = self.execute(defer, FIX)
        self.assertEqual((r["reason"], r["lookups"], r["turns"]), ("model_deferred", 0, 1))

    def test_file_receipt_loss_never_reasks_model(self):
        for cut in ("before", "after"):
            self.folder = self.root / cut
            r = self.execute(FIX, cut=cut)
            self.assertTrue(r["submitted"])
            self.assertEqual(r["turns"], 1)
            self.assertEqual(len(r["delivery"]["actions"]), 3)

    def test_predebit_including_failure_and_no_repeat(self):
        scope = dict(connection={"route": "unused"}, call_cap=1, token_stop=999)
        q = dict(system="", input=["demo"])

        def timeout(*args):
            self.assertTrue((self.root / "calls/t-0-0.debit").is_file())
            return {"error": "timeout"}

        with patch("engineering.bridge.send", side_effect=timeout) as send:
            first = Book(self.root, scope, 1).ask("t", 0, 0, q)
            again = Book(self.root, scope, 1)
            self.assertEqual(first, again.ask("t", 0, 0, q))
            with self.assertRaises(ValueError):
                again.ask("t", 0, 1, q)
            self.assertEqual(send.call_count, 1)
