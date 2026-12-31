"""The learner gets public observations only. Do not import a grading table in generation."""

from unittest import TestCase
from checks.premises.tasks import obj, txt
from checks.premise_review import fold
from discovery.record import encode
from premise_agent.domain import Job
from premise_feedback import candidates, ordered


class FeedbackTests(TestCase):
    def test_unseen_punctuation_can_be_reintroduced(self):
        sample = Job(
            "display",
            obj(text=txt(3)),
            [
                {"input": {"text": "ab"}, "output": ["a|b"]},
                {"input": {"text": "aaa"}, "output": ["aa|a"]},
            ],
            "legacy",
            "scope",
        )
        options = list(candidates(sample))
        self.assertEqual([x["input"]["text"] for x in options], ["|ab", "a|b", "ab|"])
        self.assertTrue(all(z["symbol"] == "|" and z["output_examples"] == [0, 1] for z in options))
        self.assertEqual(sorted(ordered(options)), [0, 1, 2])
        self.assertEqual(ordered(options), ordered(options))
        baseline = list(candidates(sample, novel=False))
        self.assertTrue(all(z["symbol"] != "|" for z in baseline))
        self.assertEqual(len(set(encode(z["input"]) for z in baseline)), len(baseline))

    def test_reject_changed_source_and_missing_position(self):
        with self.assertRaises(ValueError):
            fold.patches("unrelated")
        self.assertEqual(len(set(map(encode, fold.levels()))), 3072)
        self.assertTrue(fold.prediction(fold.four()[-1])["current"])
        self.assertFalse(fold.prediction(fold.four()[-1])["library"])
