"""Checks for the post-decision audits. No live model or private credentials."""

from itertools import combinations, product
from unittest import TestCase

from checks.premise_review import history, evidence, rotation
from checks.premise_callers import evaluation
from checks.premises import tasks
from decision_agent.model import parse_json
from discovery.record import digest, encode
from premise_agent.domain import accepts
from premise_agent.search import Search


class AdditionalChecks(TestCase):
    def test_question_policy_all_scopes(self):
        for bits in product([False, True], repeat=3):
            ps = {
                t: digest(t)
                for t, b in zip(["recorded", "schema", "outside"], bits, strict=True)
                if b
            }
            for n, w in enumerate(evaluation.WORLDS):
                active = evaluation.consult(ps, n, "active", "test")
                self.assertEqual(active["veto"], bool(set(ps) & set(w)))
                self.assertEqual(
                    active["veto"], evaluation.consult(ps, n, "exhaustive", "test")["veto"]
                )
                self.assertEqual(evaluation.consult(ps, n, "exhaustive", "test")["spent"], 2)
                self.assertLessEqual(active["spent"], 2)
                self.assertLessEqual(evaluation.consult(ps, n, "one", "test")["spent"], 1)
                if not ps or "recorded" in ps:
                    self.assertEqual(active["spent"], 0)
                else:
                    self.assertFalse(evaluation.consult(ps, n, "unanswered", "test")["veto"])
                    self.assertEqual(
                        evaluation.consult(ps, n, "abstain", "test")["verdict"], "unresolved"
                    )

    def test_all_available_scopes(self):
        data = evaluation.population()
        self.assertEqual(len(data), 8)
        cases = [c for rows in data.values() for c in rows]
        self.assertEqual(len(cases), 133)
        self.assertEqual(sum(len(r["uses"]) for r in cases), 297)
        self.assertEqual(sum(r["public"] for r in cases), 5)
        self.assertEqual(sum(r["inside"] for r in cases), 100)
        for r in cases:
            self.assertEqual(accepts(tasks.PORTS[r["task"]].spec, r["input"]), r["inside"])
        exceptions = [r for r in cases if not r["equivalent"]]
        self.assertEqual(len(exceptions), 1)
        self.assertIn("\x1b[", exceptions[0]["input"]["text"])
        self.assertFalse(exceptions[0]["inside"])

    def test_intervention_subsets(self):
        j = tasks.get("radius")
        p = {"control": 0, "input": {"left": 7, "right": 2}}
        sub = list(evidence.subedits(j, p))
        self.assertEqual([n for n, _ in sub], [1, 1, 2])
        self.assertEqual(len({encode(x) for _, x in sub}), 3)
        self.assertIn((2, p["input"]), sub)

    def test_search_variants_identical_when_no_proposals(self):
        j = tasks.get("radius")
        s = Search(j, j.legacy, "return x.left")
        for seed in (0, 1, 42):
            picks = rotation.intervention(s, [], seed)
            self.assertEqual(picks["fixed"], picks["model"])
            self.assertEqual(picks["local"], picks["joint"])
            self.assertEqual(picks["local"], picks["raw_tail"])
            self.assertEqual(picks["fixed_tail"], picks["fixed"])
            self.assertTrue(
                all(len({encode(p["input"]) for p in ps}) == 6 for ps in picks.values())
            )

    def test_controlled_cover_by_brute_force(self):
        sets = [set(s) for s in ("", "ab", "a", "cd", "c", "ac", "d")]
        for items in product(sets, repeat=3):
            need = set().union(*items)
            n = next(
                m for m in range(4) if any(set().union(*c) == need for c in combinations(items, m))
            )
            got = rotation.cover(items)
            self.assertEqual(got["covered"], len(need))
            self.assertEqual(len(got["tests"]), n)
            self.assertEqual(set().union(*(items[i] for i in got["tests"])), need)

    def test_history_both_clients(self):
        data = parse_json(history.REPORT.read_text("utf8"))
        self.assertEqual(set(data), {"d048", "u009"})
        for r in data.values():
            for points in r["selected"].values():
                self.assertFalse(any(p["old_right"] for p in points))
                self.assertTrue(any(p["extended_right"] for p in points))
                self.assertEqual(len(points), 6)
        self.assertTrue(data["u009"]["selected"]["local"][0]["introduced"])
