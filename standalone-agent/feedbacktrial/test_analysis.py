"""Paired estimates must count tasks, real opportunities and measured triggers separately."""
import unittest
from itertools import product

from .analysis import ARMS, available, contrast, grouped, policy, signed
from .questions import sheet


def series(state):
    return [
        dict(
            group=i,
            repo=name,
            good=x == "+",
            wrong=x == "-",
            held=x == "0",
            success=x == "+",
            wrong_edit=False,
            both=x == "+",
            strong_wrong=x == "-",
        )
        for i, (name, x) in enumerate(zip("aaabcc", state, strict=True))
    ]


class PairedTests(unittest.TestCase):
    def test_selection_is_blind_to_every_score(self):
        for eligible, used, hit, tier in product(
            (False, True), (2, 3), ("neither", "new", "known"), ("three", "extended")
        ):
            # This input lacks every grading field, including the outcome of the original.
            g = {a: {"arm": a} for a in ARMS}
            p = g["P"]
            p.update(
                eligible=eligible, used=used, known_hit=hit == "known", exposed=hit != "neither"
            )
            room = eligible and (used == 2 or tier == "extended")
            self.assertEqual(available(p, tier), room)
            for a in ARMS:
                self.assertIs(policy(g, a, tier), g[a] if room else p)
            for f, trigger in (("K", hit == "known"), ("A", hit != "neither")):
                for a in ("S", f):
                    self.assertIs(policy(g, a, tier, f), g[a] if room and trigger else p)

    def test_reject_invalid_design_even_if_ineligible(self):
        g = {"P": {"eligible": False}}
        for a, t, f in [
            ("K", "extended", "A"),
            ("P", "three", "K"),
            ("S", "three", "KA"),
            ("KA", "three", ""),
            ("S", "unbounded", "A"),
        ]:
            with self.assertRaises(ValueError):
                policy(g, a, t, f)

    def test_duplicate_and_missing_review(self):
        raw = [dict(group=j, arm=a) for a in ARMS for j in (0, 1)]
        self.assertEqual(len(grouped(raw)), 2)
        for broken in (raw[1:], raw + [raw[0]]):
            with self.assertRaises(ValueError):
                grouped(broken)

    def test_increments_are_not_all_repaired_submissions(self):
        v = contrast(series("+-+0--"), series("0+++-0"))
        self.assertEqual((v["good"]["plus"], v["good"]["minus"]), (2, 1))
        self.assertEqual(
            (v["gained"], v["harmed"], v["good_to_hold"], v["wrong_to_hold"]), (1, 0, 1, 1)
        )

    def test_leave_out_one_project_and_permute_whole_projects(self):
        a, b = series("---++0"), series("+++0++")
        v = signed(a, b, "good")
        self.assertEqual((v["plus"], v["minus"], v["same"]), (4, 1, 1))
        self.assertEqual(v["deltas"], {"a": 3, "b": -1, "c": 1})
        self.assertEqual((v["omit_min"], v["omit_max"], v["p"]), (0, 4, 0.75))
        self.assertEqual(signed(a, a, "good")["p"], 1)
        with self.assertRaises(ValueError):
            signed(a, b[::-1], "good")

    def test_only_anonymous_questions_deduped_within_task(self):
        a = dict(task="x", question="Which client?", op="ask", group="private", id=1)
        index = sheet([a, dict(a, id=2), dict(a, task="y"), dict(a, op="hold", task="z")])
        self.assertEqual({v["task"] for v in index.values()}, {"x", "y"})
        self.assertTrue(all(set(q) == {"task", "question"} for q in index.values()))
        self.assertEqual(index, sheet([dict(a, task="y"), a]))
