"""No model calls or formal candidate data are needed for these tests."""

from __future__ import annotations
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from checks.engineering.design import Trial, execute
from checks.engineering.origins import snapshot
from checks.engineering.witness import witness
from checks.engineering_review.review import (
    analyze_calls,
    baselines,
    exam,
    first_batch,
    independent_lines,
    mirror,
    outputs,
    variants,
)
from tests.test_engineering import Stub, GUEST


def example(arm: str, name: str) -> dict:
    spec = Trial(1, 1, name, False, False, arm)
    with TemporaryDirectory() as d:
        return execute(spec, Stub(spec, Path(d)))


class IndependentLineTests(unittest.TestCase):
    def test_compose_ranges(self) -> None:
        old = {"a.js": "a\nb\nc\nd\n", "b.js": "e\n"}
        result = independent_lines(
            old,
            {
                "edits": [
                    {"file": 1, "from": 3, "to": 4, "text": ""},
                    {"file": 2, "from": 1, "to": 1, "text": "G\nH"},
                    {"file": 1, "from": 1, "to": 0, "text": "Z"},
                ]
            },
        )
        self.assertEqual(result, {"a.js": "Z\na\nb\n", "b.js": "G\nH\n"})
        self.assertEqual(old["b.js"], "e\n")


@unittest.skipUnless(GUEST, "install optional engineering runtime")
class AdditionalChecks(unittest.TestCase):
    def test_unmodified_and_known_answers(self) -> None:
        self.assertEqual(len(baselines()), 28)

    def test_all_three_writer_dispositions(self) -> None:
        a = example("plain", "notice")
        b = example("independent", "notice")
        self.assertEqual(outputs(a), [witness("notice")])
        self.assertEqual(outputs(b), [witness("notice")])
        self.assertEqual([r["exact"] for r in analyze_calls(a)], [True, False, True, True])
        self.assertEqual([r["exact"] for r in analyze_calls(b)], [False])
        samples = variants([a, b])
        self.assertEqual(len(samples), 1)
        result = mirror(samples[0])
        self.assertEqual(result["before"], ["status", "retry"])
        self.assertEqual(result["after_cut"], ["status", "verify"])
        self.assertEqual(result["outcome"]["status"], "submitted")
        bad = deepcopy(b)
        bad["stages"][0]["events"][1]["before"] = "unrelated"
        with self.assertRaisesRegex(ValueError, "before action"):
            outputs(bad)

    def test_previous_behaviour_is_separate(self) -> None:
        row = example("independent", "recall")
        probe = exam(row)
        for i, s in enumerate(probe["stages"]):
            self.assertEqual(s["previous_rules"], ["old_repeats"])
            self.assertEqual(s["new_failures"], [])
            self.assertEqual(outputs(row)[i], witness("recall", i))

    def test_mutation_of_multiple_files_not_mirrored(self) -> None:
        row = example("independent", "queue")
        self.assertEqual(outputs(row)[0], witness("queue"))
        self.assertNotEqual(outputs(row)[0], snapshot("queue"))
        self.assertIsNone(first_batch(row))


if __name__ == "__main__":
    unittest.main()
