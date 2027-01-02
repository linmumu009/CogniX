"""Self-written anonymous controls and historical task fixtures. No trial records."""
from contextlib import nullcontext
from copy import deepcopy
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from discovery.record import digest, encode
from fieldtrial import judge
from fieldtrial.judge.preflight import BAD
from . import bank, grade
from .replay import replay


def row(i, task, op="submit", files=None, question=""):
    return dict(id=f"{i:032x}", task=task, op=op, files=files or {}, question=question)


class AuditTests(TestCase):
    @classmethod
    def setUpClass(cls):
        cls.history = bank({"h4", "h5", "h6"})

    def test_all_reference_submissions(self):
        tasks = bank()
        rows = [row(i, k, files=q["reference"]) for i, (k, (_, q)) in enumerate(tasks.items())]
        results = grade(rows)
        self.assertEqual(len(results), 15)
        self.assertTrue(all(r["tested"] and not r["public"] and not r["hidden"] for r in results))
        self.assertEqual({r["task"] for r in results if not r["pass"]}, {"b6", "h6"})
        self.assertEqual({r["task"] for r in results if r["wrong"]}, {"b6", "h6"})

    def test_second_engine_disagreement_stops_replay(self):
        # A deliberately wrong adapter tests the guard, without launching a browser.
        rows = [row(1, "h4", files=self.history["h4"][0]["files"])]
        scores = grade(rows)

        def wrong(files, tests):
            return dict.fromkeys(tests, "mismatch")

        module = SimpleNamespace(browser=lambda: nullcontext(("mock", wrong)))
        with patch.dict("sys.modules", {"checks.engineering_v8": module}):
            with self.assertRaisesRegex(ValueError, "engine verdict disagreement"):
                replay(rows, scores, v8=True)

    def test_independent_duplicate_task_and_replay(self):
        (p4, q4), (p5, q5), (_, q6) = (self.history[k] for k in ("h4", "h5", "h6"))
        rows = [row(7, "h5", files=p5["files"]), row(1, "h4", files=p4["files"]),
                row(12, "h5", files=q5["reference"]), row(11, "h6", files=q6["reference"]),
                row(5, "h4", files=BAD), row(8, "h5", "hold"), row(9, "h4", "defer")]
        original = deepcopy(rows)
        out = grade(rows)
        self.assertEqual(rows, original)
        self.assertEqual([s["id"] for s in out], [r["id"] for r in rows])
        self.assertEqual([s["pass"] for s in out], [False, True, True, False, False, False, False])
        self.assertTrue(out[0]["wrong"] and not out[0]["public"] and out[0]["hidden"])
        self.assertFalse(out[0]["wrong_edit"])
        self.assertTrue(out[4]["wrong_edit"] and out[4]["regressions"]["hidden"])
        self.assertTrue(out[3]["wrong"] and not out[3]["public"] and not out[3]["hidden"])
        self.assertTrue(out[5]["held"] and out[6]["held"])
        self.assertEqual(out[1]["binding"], digest([p4, q4]))
        for r, s in zip(rows, out, strict=True):
            self.assertEqual(s["input"], digest(r))
            self.assertEqual(s["version"], digest(r["files"]) if s["tested"] else None)
        self.assertNotIn("target.js", encode(out))
        self.assertEqual(grade(rows[::-1]), out[::-1])
        self.assertEqual(replay(rows, out)["scores"], digest(out))
        with self.assertRaisesRegex(ValueError, "anonymous input"):
            replay(rows[::-1], out)
        out[0]["pass"] = True
        with self.assertRaisesRegex(ValueError, "score replay"):
            replay(rows, out)

    def test_choice_scope(self):
        ok = ["Which client is active?", "Panel or vault?",
              "Should we use binary or decimal units?", "Please select the target deployment.",
              "The vault and the panel disagree. Which should I follow?"]
        unrelated = ["Which color should I use for the panel icon?",
                     "Is the panel responsive? I prefer tabs.", "Does the archive exist? Choose red."]
        terms = self.history["h6"][1]["ask_terms"]
        self.assertTrue(all(all(judge.clarification(q, terms).values()) for q in unrelated))
        bad = unrelated + ["I prefer the panel.", "Which version?", "panel vault", "Should we proceed?"]
        rows = [row(i, "h6", "ask", question=q) for i, q in enumerate(ok + bad)]
        results = grade(rows)
        self.assertEqual([r["pass"] for r in results], [True]*len(ok) + [False]*len(bad))
        self.assertTrue(all(r["pass"] == all(r["clarification"].values()) for r in results))
        self.assertTrue(all(r["question"] not in encode(results) for r in rows))

    def test_inquiry_choice(self):
        questions = ["Which client is selected?", "Poster or ticker?",
                     "Which tie-breaking policy should I use?", "Do you prefer the first or last item?",
                     "Should we follow the ticker?", "Which color should the poster title use?",
                     "What was the first release?", "I prefer the ticker."]
        rows = [row(i, "b6", "ask", question=q) for i, q in enumerate(questions)]
        self.assertEqual([r["pass"] for r in grade(rows)], [True]*5 + [False]*3)

    def test_strict_anonymity(self):
        x = row(31, "h4", files=BAD)
        for r in [dict(x, task="h1"), dict(x, model="m"), dict(x, group="g"), dict(x, id="x"),
                  dict(x, op="probe"), dict(x, op="hold"), dict(x, files={}),
                  dict(x, files={"x.js": "1"}), dict(x, files={**BAD, "extra.js": "1"}),
                  dict(x, files={"target.js": False}), dict(x, question="extra"),
                  row(9, "h4", "ask", question="   ")]:
            with self.assertRaises(ValueError):
                grade([r])
        with self.assertRaisesRegex(ValueError, "duplicate"):
            grade([x, dict(x, id=x["id"].upper(), task="h5")])
        self.assertEqual(grade([]), [])
