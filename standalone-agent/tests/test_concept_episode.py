"""Independent budgets, preemption, persistence and a model-free clean checkout."""

from __future__ import annotations

from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from concepts import Book, Episode
from concepts.__main__ import ROOT, main
from tests.test_concepts import sample, trained, sources


def advance(e: Episode) -> str:
    state = e.decide()
    q = state["question"]
    e.receive({"ticket": q["ticket"], "value": q["input"].count("1") % 2})
    return state["channel"]


class Episodes(unittest.TestCase):
    def test_stop_and_resume_at_every_read(self):
        origin = Book()
        e = Episode(origin, sample(), widths=[2, 3, 4, 5], budget=18)
        log = []
        while e.decide()["status"] == "ask":
            interrupted = e.result()
            copy = Episode(
                Book.load(origin.export()),
                sample(),
                widths=[5, 3, 2, 4],
                budget=18,
                receipts=interrupted["receipts"],
            )
            self.assertEqual(e.result(), copy.result())
            log.append(advance(e))
            self.assertEqual(log[-1], advance(copy))
            self.assertEqual(e.result(), copy.result())
        result = e.result()
        self.assertEqual(log, ["delivery"] * 2 + ["research"] * 18)
        self.assertEqual(result["research_spent"], 18)
        self.assertEqual(result["delivery"]["spent"], 2)
        self.assertEqual(result["memory"]["state"], "tested")
        self.assertEqual(e.completed().version, copy.completed().version)
        self.assertEqual(origin.export(), Book().export())

    def test_research_never_changes_delivery(self):
        direct = Episode(Book(), sample())
        trial = Episode(Book(), sample(), widths=[2, 3, 4], budget=18)
        for e in (direct, trial):
            advance(e)
            advance(e)
        self.assertEqual(direct.decide()["status"], "settled")
        answer = direct.result()["delivery"]
        self.assertEqual(trial.result()["delivery"], answer)
        while trial.decide()["status"] == "ask":
            q = trial.decide()["question"]
            trial.receive({"ticket": q["ticket"], "value": 1})
            self.assertEqual(trial.result()["delivery"], answer)
        self.assertEqual(direct.result()["research_spent"], 0)

    def test_no_transfer_or_research_can_borrow_from_the_other_account(self):
        denied = Episode(Book(), dict(sample(), budget=4), widths=[2, 3, 4], budget=100)
        self.assertEqual(denied.decide()["status"], "over_budget")
        self.assertEqual(denied.decide()["research_spent"], 0)
        limited = Episode(Book(), dict(sample(), budget=100), widths=[2, 3, 4], budget=3)
        advance(limited)
        advance(limited)
        self.assertEqual(limited.decide()["status"], "settled")
        self.assertEqual(limited.result()["stop"]["status"], "over_budget")
        self.assertEqual(limited.result()["research_spent"], 0)
        self.assertEqual(limited.result()["delivery"]["remaining"], 98)

    def test_changed_research_grant_invalidates_receipts(self):
        e = Episode(Book(), sample(), widths=[2, 3, 4], budget=18)
        for _ in range(3):
            advance(e)
        rs = e.result()["receipts"]
        for widths, budget in (([2, 3, 4], 17), ([3, 4], 18), ([], 0)):
            with self.assertRaises(ValueError):
                Episode(Book(), sample(), widths=widths, budget=budget, receipts=rs)
        with self.assertRaises(ValueError):
            e.completed()

    def test_revocation_during_experiment(self):
        book = trained()
        t = dict(sample(), criterion="new")
        episode = Episode(book, t, widths=[2, 3], budget=10)
        advance(episode)
        advance(episode)
        q = episode.decide()["question"]
        book.revoke(sources()[0]["scope"])
        with self.assertRaises(ValueError):
            episode.receive({"ticket": q["ticket"], "value": 0})

    def test_invalid_grants(self):
        for widths, budget in (
            ([1, 1], 4),
            ([False], 5),
            ([0], 10),
            ([33], 66),
            ([2], -1),
            ([2], True),
        ):
            with self.assertRaises(ValueError):
                Episode(Book(), sample(), widths=widths, budget=budget)

    def test_main_demo(self):
        out = io.StringIO()
        with redirect_stdout(out):
            code = main(
                [
                    "run",
                    "--widths",
                    "2",
                    "3",
                    "4",
                    "5",
                    "--research-budget",
                    "18",
                    "--see",
                    *"01011001100101100110",
                    "--json",
                ]
            )
        self.assertEqual(code, 0)
        result = json.loads(out.getvalue())
        self.assertEqual(result["memory"]["state"], "tested")
        self.assertEqual(result["delivery"]["answer"], True)

    def test_clean_runtime_without_project_evaluator_or_network(self):
        with TemporaryDirectory() as temp:
            dst = Path(temp)
            for folder in ("decision_agent", "inquiry", "concepts"):
                (dst / folder).mkdir()
                for f in (ROOT / folder).glob("*.py"):
                    if folder != "concepts" and f.name in ("__main__.py", "cognix.py"):
                        continue
                    shutil.copyfile(f, dst / folder / f.name)
            child = """import sys,runpy,os
sys.path.insert(0,os.getcwd())
def guard(name,args):
    if name.startswith(('socket.', 'subprocess.', 'os.system', 'urllib.')):
        raise RuntimeError(name)
sys.addaudithook(guard)
sys.argv=['concepts','run','-','--widths','2','3','4','5','--research-budget','18',
          '--see',*'01011001100101100110','--json']
runpy.run_module('concepts',run_name='__main__')
"""
            output = subprocess.run(
                [sys.executable, "-X", "utf8", "-I", "-B", "-S", "-c", child],
                cwd=dst,
                capture_output=True,
                check=True,
                timeout=20,
                input=json.dumps(sample()),
                encoding="utf8",
            )
            result = json.loads(output.stdout)
            self.assertEqual(result["memory"]["state"], "tested")
            self.assertEqual(len(result["experiments"]), 3)
