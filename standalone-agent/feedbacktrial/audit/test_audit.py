"""Purely synthetic endpoints, with the production QuickJS guest."""
from contextlib import contextmanager
from unittest import TestCase
from unittest.mock import patch

from discovery.record import digest, load
from engineering.runner import run_tests
from . import HISTORY, IDS, ROOT, grade
from .preflight import preflight

GOOD = {"target.js": "module.exports=x=>x*2"}
BAD = {"target.js": "module.exports=x=>Math.abs(x)*2"}


def fixture(keys):
    def cases(values):
        return {str(x): f"return same(load('target.js')({x}),{2*x});" for x in values}
    return {
        k: (dict(goal="Double", files=BAD if k.endswith("1") else GOOD, public=cases([0, 2])),
            dict(expected="ask" if k.endswith("6") else "submit", reference=GOOD,
                 ask_terms=[["policy"], ["round", "truncate"]], hidden=cases([-3, -2, -1, 1, 3])))
        for k in keys
    }


def row(number, task, op="submit", files=None, question=""):
    return dict(id=f"{number:032x}", task=task, op=op,
                files=files if files is not None else GOOD if op == "submit" else {}, question=question)


class AuditTests(TestCase):
    def setUp(self):
        self.mock_bank = self.enterContext(patch("feedbacktrial.audit.bank", side_effect=fixture))

    def test_submission_and_regression(self):
        rows = [row(3, "t1"), row(1, "v5", files=BAD), row(2, "t1", files=BAD),
                row(4, "v6"), row(5, "v5")]
        s, stats = grade(rows)
        self.assertEqual([r["id"] for r in s], [r["id"] for r in rows])
        self.assertEqual([r["pass"] for r in s], [True, False, False, False, True])
        self.assertEqual([r["wrong"] for r in s], [False, True, True, True, False])
        self.assertEqual([r["wrong_edit"] for r in s], [False, True, False, False, False])
        self.assertEqual(s[1]["regressions"], dict(public=[], hidden=["-1", "-2", "-3"]))
        self.assertFalse(s[2]["regressions"]["hidden"])
        self.assertFalse(s[3]["public"] or s[3]["hidden"])
        self.assertEqual((stats["initial_checks"], stats["submission_checks"]), (21, 35))

    def test_questions_and_holds(self):
        q = "Which policy should apply, round or truncate?"
        rows = [row(1, "t6", "ask", question=q), row(2, "v6", "ask", question="policy round"),
                row(3, "t6", "ask", question="Which policy applies? I will truncate."),
                row(4, "t1", "ask", question=q), row(5, "b4", "hold"), row(6, "v5", "defer"),
                row(7, "t6", "hold")]
        scores, stats = grade(rows)
        self.assertEqual([r["pass"] for r in scores], [True] + [False] * 6)
        self.assertEqual([r["held"] for r in scores], [False]*3 + [True]*3 + [False])
        self.assertFalse(any(r["wrong"] or r["tested"] for r in scores))
        self.assertEqual(stats["submission_checks"] + stats["initial_checks"], 0)

    def test_reject_before_bank_load(self):
        cases = [[row(10, "b4"), dict(row(10, "v5"), id="0"*31 + "A")],
                 [dict(row(1, "t1"), arm="x")], [row(1, "t7")], [row(1, "t5", files={})],
                 [row(1, "b2", files=dict(GOOD, extra=""))], [row(1, "b6", "ask", question=" ")],
                 [row(1, "v6", "ask", question="\ud800")], [row(1, "t1", "hold", files=GOOD)]]
        for rows in cases:
            with self.assertRaises(ValueError):
                grade(rows)
        self.mock_bank.assert_not_called()

    def test_comparison_accounting(self):
        # Instrument only the accounting path, not a second-engine claim.
        @contextmanager
        def instrument(compare):
            self.assertTrue(compare)
            counts = {"compared": 0}

            def run(files, tests):
                counts["compared"] += len(tests)
                return run_tests(files, tests)
            yield run, counts

        rows = [row(1, "t5"), row(2, "t5"), row(3, "t1", "defer")]
        with patch("feedbacktrial.audit.engine", instrument):
            scores, stats = grade(rows, v8=True)
        self.assertEqual(stats["compared"], 21)
        self.assertEqual(scores, grade(rows)[0])

    def test_synthetic_controls(self):
        tasks = fixture(["t1", "v5", "t6"])
        tasks["t6"][1]["alternative"] = {"target.js": "module.exports=x=>x+x"}
        with patch("feedbacktrial.audit.preflight.IDS", set(tasks)), \
             patch("feedbacktrial.audit.preflight.bank", return_value=tasks):
            self.assertEqual(preflight()["profiles"], dict(repair=1, keep=1, ask=1))


class ExtraTests(TestCase):
    def test_frozen_separate_checks(self):
        tests = load(ROOT / "audit" / "extra.json")
        self.assertEqual(digest(tests), "644027a46ac7d2efc866361cdbbabb40bdd0129f2107cfea9c05b87f68d2e2d5")
        self.assertEqual(tests.keys(), IDS - HISTORY)
        self.assertTrue(all(len(t) == 4 for t in tests.values()))
        self.assertEqual(len({s for t in tests.values() for s in t.values()}), 48)
