from __future__ import annotations
import unittest
from deliberation.loop import observed
from checks.eleven.services import domains
from checks.eleven_extra.campaign import grant
from checks.eleven_extra.fresh import fresh
from checks.eleven_boundary.inputs import panel
from checks.eleven_boundary.selection import choose
from checks.eleven_boundary.score import errors, confirm
from discovery.record import encode


class Probes(unittest.TestCase):
    def test_area(self):
        for d in domains():
            new = panel(d)
            prior = {encode(p) for p in d.public + d.menu + d.holdout + tuple(fresh(d))}
            self.assertEqual(len(set(map(encode, new)) - prior), 256)
            permission = grant(d, 0)
            if permission:
                self.assertFalse(any(permission[2](p) for p in new))

    def test_predictions_and_agreement_signal(self):
        points = [dict(s=chr(65 + i)) for i in range(16)]
        hist = [dict(input=dict(s="C"), output="same")]
        a = [observed("same") for _ in points]
        b = a[:]
        b[9] = observed("no")
        a[2] = b[2] = observed([1, 2])
        self.assertEqual(choose(points, hist, a, [a, b])["dissent"], 9)
        self.assertEqual(choose(points, hist, a, [a, b])["joint"], 2)
        with self.assertRaises(ValueError):
            choose([points[0]] * 16, hist, a, [a, b])

    def test_unconfirmed_or_engine_difference_is_separate(self):
        cells = [observed(1), observed(2), observed(3), dict(error="timeout")]
        flags = dict(disagree={"1": "mismatch"}, mismatch={"0": {"0": "mismatch", "2": "limit"}})
        self.assertEqual(errors(cells, [observed(0)] * 4, flags, 0), ([0], [1, 2, 3]))

    def test_count_only_reproducible_error(self):
        d = next(domains())
        point = panel(d)[1]
        bad = observed("!")

        def retry(v, p):
            return [observed(d.task(0).public[0]["output"]), bad]

        record = confirm(d, 0, point, "new", bad, retry)
        self.assertFalse(record["held"])
        self.assertEqual(record["lookups"], 3)
        self.assertTrue(record["steps"][0]["retracted"])
