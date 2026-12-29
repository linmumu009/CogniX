"""Regression for the Stage 5D A-round scoring interruption."""

from itertools import product
import unittest

from checks.discovery import calibration, release
from discovery.features import Rule, load_expr
from discovery.doubt import rivals


class CalibrationTests(unittest.TestCase):
    def test_truth_equivalence_does_not_imply_equal_countermodels(self):
        words = tuple(map("".join, product("01", repeat=6)))
        separate = Rule((1, -1), (0, 1, 1, 0))
        compact = Rule((load_expr(["xor", 1, -1]),), (0, 1))
        self.assertTrue(all(separate.predict(x) == compact.predict(x) for x in words))
        for rule, count in ((separate, 17), (compact, 15)):
            alts = calibration.alternatives(words, rule.describe())
            self.assertEqual(len(alts) - 1, count)
            self.assertEqual({tuple(v[x] for x in words) for v in alts}, set(rivals(rule, words)))

    def test_matched_comparison_must_hold_under_both_rules(self):
        r = calibration.run(19, 4)
        low, high = r["by_rule"]
        self.assertNotEqual(low["representation"], high["representation"])
        self.assertEqual(r["changed"], min(low["changed"], high["changed"]))
        self.assertEqual(r["opposite"], max(low["opposite"], high["opposite"]))

    def test_binds_original_sources_and_amendment(self):
        original = release.validate()
        changed = {k for k, v in release.sources().items() if original["sources"][k] != v}
        self.assertEqual(
            changed, {"checks/discovery/calibration.py", "checks/discovery/release.py"}
        )
