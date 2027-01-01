from unittest import TestCase

from .protocol import schedule
from .supplement import alternatives, choose, diagnostic, paired_files


class Extra(TestCase):
    def setUp(self):
        self.example = dict(version="v", ok=False, public_failed=[1], submitted=False,
                            correct=False, tokens=20, ms=50, calls=1, deferred=False)
        self.sample = [dict(self.example, **r) for r in schedule()]

    def test_only_failed_example_causes_second_draw(self):
        for first in (dict(version=None, public_failed=[]),
                      dict(version="v", public_failed=[], hidden_failed=[1]),
                      dict(version="v", public_failed=[], hidden_failed=[])):
            self.assertEqual(choose(first, 2), [first])
        self.assertEqual(choose(self.example, 2), [self.example, 2])

    def test_draws_rotate(self):
        for r in self.sample:
            if r["rep"] == 2:
                r.update(ok=True, submitted=True, correct=True, public_failed=[])
        rows = alternatives(self.sample)
        self.assertEqual(len(rows), 8)
        for r in rows:
            self.assertEqual(r["retry"]["calls"], 12 if r["first"] == 1 else 6)
            self.assertEqual(r["retry"]["ok"], 6)
            self.assertEqual(r["once"]["ok"], 6 if r["first"] == 2 else 0)

    def test_restriction_and_outcome(self):
        failed = next(r for r in self.sample if r["arm"] == "B")
        failed.update(version=None, public_failed=[], error="length", tokens=None)
        pair = next(p for p in paired_files(self.sample)
                    if p["model"] == failed["model"] and p["contrast"] == "B-A")
        self.assertEqual((pair["total"],pair["both"]), (12,11))
        diag = next(p for p in diagnostic(self.sample)
                    if p["model"] == failed["model"] and p["arm"] == "B")
        self.assertEqual(diag["outcomes"], {"public":11, "prepare-length":1})
        self.assertIsNone(diag["tokens"])
