"""Synthetic scored rows only. Run under -B -S from standalone-agent."""
from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from .summarize import holm, report, summarize, uncertainty


def row(task, arm, ok, model="left", rep=1, level="simple", **changes):
    ok = bool(ok)
    record = dict(id=f"{model}-{task}-{arm}-{rep}", task=task, model=model, arm=arm, rep=rep,
                  level=level, ok=ok, submitted=ok, correct=ok, calls=1 + (arm in "BDE"),
                  tokens=80, cached=16, ms=100, error="", edited=True, deferred=False)
    record.update(changes)
    return record


def pick(result, name="B-A", models=("left",), level="all"):
    selected, = (e for e in result["effects"] if e["models"] == list(models)
                 and e["contrast"] == name and e["level"] == level)
    return selected


class AnalysisTests(unittest.TestCase):
    def test_long_complete_note_is_not_a_cutoff(self):
        result = summarize([row("x", "B", False, error="note_length"),
                            row("x", "A", False, error="length")])
        b,a = pick(result)["paired_arms"]
        self.assertEqual((b["errors"], b["truncated"], a["truncated"]), (1,0,1))

    def test_task_weight_is_not_repeat_weight_and_matched_cost_uses_failures(self):
        rows = [row("x", "A", 0, rep=i) for i in (1, 2)]
        rows += [row("x", "B", 1, rep=i) for i in (1, 2)]
        rows += [row("y", "A", 1), row("y", "B", 0), row("z", "B", 0)]
        result = summarize(rows)
        e = pick(result)
        self.assertEqual((e["tasks"], e["pairs"], e["missing_pairs"]), (2, 3, 1))
        self.assertEqual(e["estimate"], 0)
        self.assertEqual(e["by_task"], {"x": 1, "y": -1})
        self.assertEqual(e["leave_range"], [-1, 1])
        self.assertEqual(e["pair_outcomes"], dict(win=2, loss=1, both_ok=0, neither_ok=0))
        self.assertEqual(e["paired_arms"][0]["resources"]["calls"]["per_ok"], 3)
        self.assertEqual(e["resources"]["calls"]["delta"], 1)
        raw_b, = [a for a in result["arms"] if a["arm"] == "B" and a["level"] == "all"]
        self.assertEqual(raw_b["raw_rate"], .5)
        self.assertAlmostEqual(raw_b["task_rate"], 1 / 3)
        self.assertEqual(raw_b["resources"]["calls"]["per_ok"], 4)
        self.assertIn("净差抵消", report(result))

    def test_interaction_optional_arms_and_incomplete_blocks(self):
        rows = [row("x", arm, arm in "BCO") for arm in "ABCDEVO"]
        rows += [row("y", "A", 1), row("y", "B", 0)]
        result = summarize(rows)
        expected = {"B-A": 0, "D-C": -1, "C-A": 1, "D-B": -1, "interaction": -2,
                    "B-E": 1, "V-A": 0, "O-V": 1}
        for name, value in expected.items():
            self.assertEqual(pick(result, name)["estimate"], value)
        self.assertEqual(pick(result)["complete_abcd"], dict(pairs=1, estimate=1))
        self.assertEqual(pick(result, "B-E")["missing_pairs"], 0)
        self.assertEqual(pick(result, "interaction")["missing_pairs"], 1)
        self.assertIsNone(pick(result, "interaction")["pair_outcomes"])
        self.assertEqual(pick(result, "B-E")["resources"]["calls"]["delta"], 0)
        self.assertEqual(pick(result, "V-A")["all_pairs_zero"], True)
        self.assertNotEqual(pick(result)["all_pairs_zero"], True)

    def test_exact_joins_for_cross_model_deltas_and_triple_difference(self):
        rows = [row("x", a, a in good, model=m)
                for m, good in (("left", "BC"), ("right", "AD")) for a in "ABCD"]
        rows += [row("x", "A", 1, rep=2), row("x", "B", 0, rep=2)]
        rows += [row("y", "A", 1, rep=1), row("y", "B", 0, rep=1),
                 row("y", "A", 0, model="right", rep=2), row("y", "B", 1, model="right", rep=2)]
        result = summarize(rows)
        pair = ("left", "right")
        e = pick(result, "B-A", pair)
        self.assertEqual(e["sides"], dict(left=1, right=-1))
        self.assertEqual(e["estimate"], -2)
        self.assertTrue(e["model_reversal"])
        self.assertEqual((e["pairs"], e["missing_pairs"]), (1, 3))
        self.assertEqual(pick(result, "interaction", pair)["estimate"], 4)
        self.assertEqual(pick(result, "A", pair)["estimate"], 1)
        self.assertEqual(pick(result, "A", pair)["pair_outcomes"]["win"], 1)
        self.assertIn("模型异号", report(result))

    def test_repetition_reversal_cancellation_and_strata(self):
        rows = [row("x", "A", 0), row("x", "B", 1),
                row("x", "A", 1, rep=2), row("x", "B", 0, rep=2)]
        e = pick(summarize(rows))
        self.assertEqual(e["common_reps"]["estimates"], [1, -1])
        self.assertTrue(e["common_reps"]["reversal"])
        self.assertEqual(e["common_reps"]["reversed_tasks"], ["x"])
        self.assertIsNone(e["conditional_positive_ci95"])
        self.assertIsNone(e["holm_p"])
        self.assertFalse(e["all_pairs_zero"])
        rows += [row("y", "A", 1, level="multi"), row("y", "B", 0, level="multi"),
                 row("z", "A", 0, level="open"), row("z", "B", 1, level="open")]
        result = summarize(rows)
        gap, = [g for g in result["level_differences"] if g["reversal"]]
        self.assertEqual(gap["levels"], ["multi", "open"])
        self.assertEqual(gap["difference"], 2)

    def test_model_reversal_can_depend_on_one_question(self):
        rows = [row(t, a, a == target and t != "tie", model=m)
                for t in ("informative", "tie") for a in "AB"
                for m, target in (("left", "A"), ("right", "B"))]
        result = summarize(rows)
        e = pick(result, "B-A", ("left", "right"))
        self.assertTrue(e["model_reversal"])
        sensitivity = e["model_reversal_leave_one_out"]
        self.assertFalse(sensitivity["informative"]["reversal"])
        self.assertTrue(sensitivity["tie"]["reversal"])
        self.assertIn("删题后仍异号 1/2", report(result))

    def test_full_grid_identities_and_record_order(self):
        levels = ["simple", "multi", "open"]
        rows = [row(t, a, (t + i + 2 * rep + j * t) % 4 < 2, model=m, rep=rep, level=levels[t % 3])
                for j, m in enumerate(("left", "right", "third")) for t in range(6)
                for i, a in enumerate("ABCDEVO") for rep in (1, 2)]
        result = summarize(rows)
        self.assertEqual(result, summarize(rows[::-1]))
        for models in (("left",), ("left", "right"), ("right", "third")):
            for level in ["all", *levels]:
                effects = {c: pick(result, c, models, level)["estimate"]
                           for c in ("B-A", "D-C", "C-A", "D-B", "interaction")}
                self.assertAlmostEqual(effects["interaction"], effects["D-C"] - effects["B-A"])
                self.assertAlmostEqual(effects["interaction"], effects["D-B"] - effects["C-A"])
        self.assertIn("五个主比较", report(result))

    def test_missing_cost_status_and_no_calibration_contamination(self):
        rows = [row("k", "K", 1, level="calibration"),
                row("x", "A", 0, submitted=True, tokens=None, cached=None, ms=None, error="length"),
                row("x", "B", 0, correct=True, edited=False, deferred=True, error="call_cap"),
                row("y", "A", 1), row("y", "B", 0, error="max_output_tokens")]
        result = summarize(rows)
        a, b = pick(result)["paired_arms"][::-1]
        self.assertEqual(a["false_delivery"], 1)
        self.assertEqual(b["missed_delivery"], 1)
        self.assertEqual((b["truncated"], b["errors"], b["deferred"], b["unedited"]), (1, 2, 1, 1))
        self.assertEqual(a["resources"]["tokens"], dict(known_sum=80, missing=1, per_ok=None))
        self.assertIsNone(b["resources"]["calls"]["per_ok"])
        self.assertIsNone(pick(result)["resources"]["ms"]["delta"])
        self.assertEqual(pick(result)["tasks"], 2)
        self.assertEqual(pick(result, "O-V")["tasks"], 0)
        self.assertNotIn("k", result["levels"])
        self.assertIn("没有完整配对", report(summarize(rows[:1])))

    def test_sign_interval_and_family_adjustment(self):
        e = uncertainty([1, 1, 1, 1, 0], 1)
        self.assertEqual(e["sign_p"], .125)
        lo, hi = e["conditional_positive_ci95"]
        self.assertAlmostEqual(lo, .025 ** .25)
        self.assertEqual(hi, 1)
        self.assertAlmostEqual(uncertainty([-1], 1)["conditional_positive_ci95"][1], .975)
        self.assertEqual(uncertainty([1, -1], 1)["sign_p"], 1)
        cells = [dict(sign_p=p, tasks=1, holm_p=None) for p in (.04, .01, .011, None)]
        self.assertEqual(holm(cells), 4)
        self.assertEqual([e["holm_p"] for e in cells], [.08, .04, .04, None])

    def test_reject_bad_inputs(self):
        r = row(1, "A", 0)
        invalid = [[], [r, dict(r, id="other")], [r, dict(r, arm="B")], [dict(r, ok=1)],
                   [dict(r, rep=3)], [dict(r, arm="Q")], [dict(r, tokens=-1)], [dict(r, calls=None)],
                   [r, row(1, "C", 1, level="open")], [dict(r, arm="K")]]
        for rows in invalid:
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                summarize(rows)

    def test_cli_writes_utf8_and_never_overwrites(self):
        with TemporaryDirectory(dir=Path(__file__).resolve().parent) as folder:
            source = Path(folder) / "自造.json"
            output = Path(folder) / "结果"
            source.write_text(json.dumps([row("x", "A", 0), row("x", "B", 1)]), encoding="utf-8")
            cmd = [sys.executable, "-X", "utf8", "-B", "-S", "-m", "crossover.analysis.summarize",
                   str(source), str(output)]
            root = Path(__file__).resolve().parents[2]
            subprocess.run(cmd, cwd=root, capture_output=True, check=True)
            data = json.loads((output / "summary.json").read_text(encoding="utf-8"))
            self.assertEqual(pick(data)["estimate"], 1)
            self.assertEqual(len(data["plan_sha256"]), 64)
            before = (output / "REPORT.md").read_text(encoding="utf-8")
            self.assertIn("交叉盲测", before)
            self.assertNotEqual(subprocess.run(cmd, cwd=root, capture_output=True).returncode, 0)
            self.assertEqual((output / "REPORT.md").read_text(encoding="utf-8"), before)


if __name__ == "__main__":
    unittest.main()
