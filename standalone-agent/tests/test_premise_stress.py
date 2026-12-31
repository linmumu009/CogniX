"""Coverage tests for the optional post-repair perturbations."""

from unittest import TestCase
from checks.premise_stress import mutate, experiment
from checks.premises import tasks


class AlterationTests(TestCase):
    def test_counts_only_previously_working_independent_calls(self):
        point = experiment.classify(
            ["different"] * 4,
            ["same", "different"],
            ["different", "same", "same", "same"],
            [0, 1, 2],
            {"a": [0], "b": [1]},
        )
        self.assertEqual(point["new"], [1, 2])
        self.assertEqual(point["exposed"], {"a": 0, "b": 1})
        self.assertEqual(point["affected"], 3)
        missed = experiment.classify(["different", "same"], [], ["same", "same"], [1], {})
        self.assertEqual(missed["status"], "no_independent_failure")
        unknown = experiment.classify(["unknown"], [], ["same"], [0], {})
        self.assertEqual(unknown["status"], "unreadable")

    def test_deterministic_sampling(self):
        rows = [{"code": str(i), "kind": "condition" if i == 11 else "flag"} for i in range(21)]
        self.assertEqual(mutate.sample(rows), mutate.sample(rows[::-1]))
        self.assertEqual(len(mutate.sample(rows)), mutate.CAP)
        self.assertIn("condition", {r["kind"] for r in mutate.sample(rows, 2)})

    def test_only_parse_changed_syntax(self):
        try:
            mutate.parser()
        except FileNotFoundError:
            self.skipTest("optional offline TypeScript parser not installed")
        old = "module.exports = x=>{\n if(x.a<2)return 0\n return x.a\n}\n"
        new = old.replace(" return x.a\n", " return x.a>=x.b ? 'left < 1' : 'right > 2'\n")
        spec = tasks.obj(a=tasks.SMALL, b=tasks.SMALL)
        variants, identity = mutate.candidates(
            [mutate.request(spec, old, new), mutate.request(spec, old, old)]
        )
        self.assertFalse(identity)
        self.assertEqual({v["line"] for v in variants}, {3})
        self.assertEqual({v["kind"] for v in variants}, {"field", "branch", "condition"})
        self.assertTrue(all("left < 1" in v["code"] for v in variants))
        self.assertTrue(all("if(x.a<2)return 0" in v["code"] for v in variants))
