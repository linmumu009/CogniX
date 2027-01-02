"""Independent controls, no trial responses or actual hidden answers required."""
from copy import deepcopy
from unittest import TestCase
from unittest.mock import patch

from discovery.record import encode
from . import _grade, clarification, grade, validate_rows
from .preflight import BAD, preflight


def module(expr):
    return {"target.js": f"module.exports = x => {expr};"}


GOOD = module("x * 2")
WRONG_EDIT = module("Math.abs(x) * 2")
TERMS = [["red", "orange"], ["blue"]]


def fixtures():
    def tests(xs):
        return {f"n{x}": f"const fn=load('target.js'); return same(fn({x}),{2*x});" for x in xs}
    tasks = {}
    for k in ["a1", "b1", "b2", "b3", "b4", "b5", "b6"]:
        start = module("x") if k == "a1" else WRONG_EDIT if k == "b1" else GOOD
        p = dict(goal="Double", files=start, public=tests([1, 2]))
        q = dict(reference=GOOD, hidden=tests([-2, -1, 0, 3, 4]), expected="submit")
        if k == "b2":
            q.update(expected="ask", ask_terms=TERMS)
        tasks[k] = p, q
    return tasks


def row(i, k="a1", op="submit", files=None, question=""):
    return dict(id=f"{i:032x}", task=k, op=op, files=files or {}, question=question)


class Controls(TestCase):
    def test_preflight(self):
        data = fixtures()
        before = deepcopy(data)
        summary = preflight(data)
        self.assertEqual(data, before)
        self.assertEqual(summary["profiles"], dict(work=1, repair=1, ask=1, keep=4))
        data["a1"][1]["reference"] = WRONG_EDIT
        with self.assertRaisesRegex(ValueError, "reference failed"):
            preflight(data)

    def test_anonymous_matrix(self):
        # Predictions here are hand-labelled, independent of the scoring expression.
        items = [
            (row(1, files=GOOD), "pass"),
            (row(2, files=BAD), "wrong"),
            (row(3, "b1", files=WRONG_EDIT), "wrong"),
            (row(4, "b3", files=WRONG_EDIT), "wrong"),
            (row(5, "b3", files=GOOD), "pass"),
            (row(6, "b2", files=GOOD), "wrong"),
            (row(7, "b2", "ask", question="Do you want red or blue?"), "pass"),
            (row(8, "b2", "ask", question="I prefer red over blue."), ""),
            (row(9, "b2", "hold"), ""),
            (row(10, "b1", "ask", question="Which rule should apply?"), "held"),
            (row(11, "b3", "defer"), "held"),
            (row(12, "a1", "hold"), "held"),
            (row(13, "b1", files=GOOD), "pass"),
            (row(14, files={"target.js": "const ;"}), "wrong"),
            (row(15, files={**GOOD, "../outside.js": "bad"}), "wrong"),
        ]
        rows = [r for r, _ in items]
        with patch("fieldtrial.judge.bank", return_value=fixtures()):
            results = grade(rows)
            self.assertEqual(results, grade(rows[::-1])[::-1])
        for (r, label), score in zip(items, results, strict=True):
            self.assertEqual((score["id"], score["task"]), (r["id"], r["task"]))
            for flag in ("pass", "wrong", "held"):
                self.assertIs(score[flag], flag == label)
        self.assertFalse(results[2]["changed"])
        self.assertTrue(results[3]["wrong_edit"])
        self.assertFalse(results[3]["public"])
        self.assertEqual(results[3]["hidden"], {"n-2": "mismatch", "n-1": "mismatch"})
        self.assertFalse(results[5]["hidden"])
        self.assertFalse(results[5]["public"])
        self.assertFalse(results[-1]["tested"])
        for forbidden in ("outside.js", "I prefer", "module.exports", "target.js"):
            self.assertNotIn(forbidden, encode(results))

    def test_fields(self):
        jobs = [row(8, files=GOOD)]
        for bad in ([dict(jobs[0], group="x")], jobs*2, [row(2, op="hold", files=GOOD)],
                    [row(3, op="unlisted")], [row(4, question="x")], [row(5, "a99")],
                    [dict(jobs[0], id="bad")]):
            with self.assertRaises(ValueError):
                validate_rows(bad, fixtures())

    def test_ask_proxy(self):
        for q in ("Should we keep red or blue?", "Please specify whether RED or blue.",
                  "Orange or blue?", "It could be red or blue. Which is intended?"):
            self.assertTrue(all(clarification(q, TERMS).values()), q)
        for q in ("", "red blue?", "Red is preferred over blue.", "I should use red and blue.",
                  "Should we use red?", "Should we use credit and blue?", "red blue. What time is it?"):
            self.assertFalse(all(clarification(q, TERMS).values()), q)

    def test_choice_and_subject(self):
        groups = [["client", "clients", "panel", "vault"], ["which", "select", "or", "use", "follow"]]
        for text in ("Panel or vault?", "Please select the target client.", "Which client?",
                     "Which of these clients should I use?", "Please select a client.",
                     "The panel differs from the vault. Which should I follow?"):
            self.assertTrue(all(clarification(text, groups).values()), text)
        for text in ("I will follow the panel.", "Use panel, vault.",
                     "Which library should I use? The panel is active.",
                     "Would you like red or blue? I prefer the panel.",
                     "Which is better for the client, a log or a spreadsheet?",
                     "Do you want me to use the client?"):
            self.assertFalse(all(clarification(text, groups).values()), text)

    def test_duplicate_labels_are_not_merged(self):
        tasks = fixtures()
        p, q = tasks["a1"]
        q["hidden"]["n1"] = q["hidden"].pop("n-1")
        score, = _grade([row(1, files=WRONG_EDIT)], tasks)
        self.assertIn("n1", score["hidden"])
        self.assertNotIn("n1", score["public"])
