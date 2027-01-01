from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from discovery.record import load
from model_agent.conditional import ConditionalAgent
from model_agent.conditional.__main__ import local_sources
from model_agent.protocol import SCHEMA

HERE = Path(__file__).resolve().parents[1] / "model_agent/conditional"
PLAN, = load(HERE / "turns.json")


class ConditionalTests(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name) / "task"
        self.policy, self.allowed, self.lookup = local_sources(load(HERE / "example.json"))

    def execute(self, *plans, cut=""):
        it = iter(plans)
        self.queries = []

        def decide(q):
            self.queries.append(q)
            return {"plan": next(it)}

        self.agent = ConditionalAgent(self.policy, self.allowed, self.lookup, self.out)
        return self.agent.run(decide, len(plans), cut=cut)

    def test_choose_second_on_novel_witness_and_restore_interrupted_write(self):
        result = self.execute(PLAN, cut="after")
        self.assertTrue(result["submitted"])
        self.assertEqual(result["lookups"], 3)
        self.assertIn(PLAN["alternative"], (self.out / "src-copy/port.js").read_text())
        q, = self.queries
        self.assertIn("resolve", q["schema"]["properties"]["plan"]["properties"]["op"]["enum"])
        self.assertNotIn("resolve", SCHEMA["properties"]["plan"]["properties"]["op"]["enum"])
        self.assertNotIn("[.]{3,}", str(q))

    def test_first_can_win(self):
        r = self.execute(dict(PLAN, body=PLAN["alternative"], alternative=PLAN["body"]))
        self.assertTrue(r["submitted"])
        self.assertEqual(len(self.queries), 1)

    def test_probe_alone_never_delegates(self):
        r = self.execute(dict(PLAN, op="probe"))
        self.assertFalse(r["submitted"])
        self.assertFalse((self.out / "src-copy").exists())

    def test_tie_returns_to_model(self):
        r = self.execute(dict(PLAN, inputs=["Other"]), PLAN)
        self.assertTrue(r["submitted"])
        self.assertEqual(r["lookups"], 6)
        self.assertIn("no_unique_winner", str(self.queries[1]))

    def test_common_error_needs_new_code(self):
        same_error = "return x.s.toLowerCase();"
        r = self.execute(dict(PLAN, alternative=same_error),
                         dict(PLAN, op="deliver", body=PLAN["alternative"], alternative="", inputs=[]))
        self.assertTrue(r["submitted"])
        self.assertEqual(r["lookups"], 3)
        self.assertIn("no_unique_winner", str(self.queries[1]))

    def test_syntax_error_is_not_a_discriminating_observation(self):
        r = self.execute(dict(PLAN, body="return (;"))
        self.assertFalse(r["submitted"])
        self.assertEqual(self.agent.history[0]["receipt"]["status"],
                         "need_two_previously_viable_predictions")

    def test_already_refuted_body_cannot_force_automatic_fallback(self):
        r = self.execute(dict(PLAN, op="probe"), dict(PLAN, inputs=["Q.."]))
        self.assertFalse(r["submitted"])
        self.assertEqual(self.agent.history[-1]["receipt"]["status"],
                         "need_two_previously_viable_predictions")

    def test_minimum_still_required(self):
        self.policy = replace(self.policy, minimum=2)
        r = self.execute(PLAN)
        self.assertFalse(r["submitted"])
        self.assertEqual(self.agent.history[0]["receipt"]["status"], "missing_required_probes")

    def test_unauthorized_points_do_not_touch_reference(self):
        r = self.execute(dict(PLAN, inputs=["_"]), dict(PLAN, inputs=["a" * 25]),
                         dict(PLAN, inputs=["A"]), dict(PLAN, alternative=""))
        self.assertEqual(r["lookups"], 0)
        self.assertFalse(r["submitted"])

    def test_same_code_is_one_prediction(self):
        r = self.execute(dict(PLAN, body=PLAN["alternative"]))
        self.assertFalse(r["submitted"])
        self.assertEqual(r["local_cells"], 4)

    def test_unique_winner_can_still_fail_outside_the_observation(self):
        # A single contraction of the first adjoining pair fits three dots but fails two.
        one_pair = "return x.s.toLowerCase().replace('..', '.');"
        r = self.execute(dict(PLAN, alternative=one_pair))
        self.assertTrue(r["submitted"])
        x = {"s": "X..Y"}
        actual, = self.agent.bench.read(r["delivery"]["version"], [x])
        self.assertEqual(actual["value"]["result"], "x.y")
        self.assertEqual(self.lookup("formatter", x)[1], "x..y")

    def test_second_probe_disproves_whole_pair_and_requires_revision(self):
        one_pair = "return x.s.toLowerCase().replace('..', '.');"
        r = self.execute(dict(PLAN, inputs=["X...Y", "X..Y"], alternative=one_pair),
                         dict(PLAN, op="deliver", body=PLAN["alternative"], alternative="", inputs=[]))
        self.assertIn("no_unique_winner", str(self.queries[1]))
        self.assertTrue(r["submitted"])
        self.assertEqual((r["turns"], len(r["evidence"])), (2, 2))
