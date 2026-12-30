"""Independent offline review of the green-entry experiment. No provider access."""

from __future__ import annotations

from copy import deepcopy
from functools import lru_cache
import unittest

from checks.green_review import compatibility, independent, local, repository, transfer
from checks.green_review.packages import run_all, resolve
from checks.green_review.source import archive, package_root, signatures, RELEASES
from checks.responsibility.campaign import debit, play, schedule
from checks.responsibility.corpus import ALL, get
from checks.responsibility.sources import project
from checks.responsibility.variants import paired
from engineering.runner import ROOT
from engineering.workspace import revision
from responsibility.localize import hunks, mix

VM = (ROOT / "node_modules" / "quickjs-emscripten").is_dir()


def have_packages():
    try:
        return all(package_root(p).is_dir() for p in RELEASES)
    except ValueError:
        return False


INSTALLED = have_packages()


def trial(wave, side):
    return next(t for t in schedule() if t.wave == wave and t.name == "number" and t.start == side)


def fake(k, i, j, q):
    p = {
        "duty": "Keep negative zero",
        "anchor": "Object.is(value, -0)",
        "kind": "legacy",
        "body": "const {stringifyNumber:f}=load('stringifyNumber.js');return f({value:stress?-0:0});",
    }
    plan = {"recommend": "keep", "reason": "check spelling", "experiments": [p]}
    return {
        "debit": debit(k, i, j, q, "fixture"),
        "us": 5,
        "reply": {"plan": plan, "input_tokens": 4, "output_tokens": 4, "total_tokens": 8},
    }


@lru_cache(None)
def receipt(wave, side):
    return play(trial(wave, side), fake, "fixture")


class Recovery(unittest.TestCase):
    def test_reversals_match_bit_substitutions_for_all_edits(self):
        for k in ALL:
            for side in (True, False):
                c = get(k).change(paired(k, side))
                parts = hunks(c.base, c.current)
                for i, h in enumerate(parts):
                    flags = "1" * i + "0" + "1" * (len(parts) - i - 1)
                    self.assertEqual(
                        independent.backed_out(c.base, c.current, h), mix(c, parts, flags)
                    )

    def test_out_of_range_reversal_rejected(self):
        with self.assertRaises(ValueError):
            independent.backed_out(
                {"x": "a"}, {"x": "b"}, {"name": "x", "current": [0, 2], "base": [0, 1]}
            )

    def test_release_restrictions(self):
        self.assertEqual(resolve("sub/b.js", "require('../a.js')"), "require('a.js')")
        with self.assertRaises(ValueError):
            resolve("b.js", "require('../a.js')")

    @unittest.skipUnless(INSTALLED, "needs the release files for upstream tests")
    def test_imported_module_hashes(self):
        for p in RELEASES:
            self.assertEqual(signatures(p), archive()[p]["files"])

    def test_balance_never_uses_an_arm_decision(self):
        report = {
            "balanced": ["lines"],
            "versions": {"x": {"bad": []}, "y": {"bad": ["negative"]}},
            "references": {"t": {"fixed": "y", "public": "x"}},
        }
        case = {"key": "t", "panel": "paired", "name": "number", "start_revision": "x"}
        self.assertFalse(compatibility.strict(case, report))
        self.assertTrue(compatibility.strict({**case, "panel": "fresh"}, report))
        self.assertFalse(
            compatibility.strict({**case, "panel": "fresh", "start_revision": "y"}, report)
        )
        self.assertTrue(compatibility.prior_pass(case, "public", report))
        self.assertFalse(compatibility.prior_pass(case, "fixed", report))


@unittest.skipUnless(VM, "install engineering dependencies to run independent replays")
class Replay(unittest.TestCase):
    def test_reconstruct_and_reject_changed_evidence(self):
        r, v = receipt(1, "fault")
        self.assertEqual(independent.reconstruct(r), v)
        self.assertEqual(independent.audit([r])["requests"], 1)
        with self.assertRaises(ValueError):
            independent.audit([r, r])
        copy = deepcopy(r)
        copy["arms"]["discover"]["investigations"][0]["results"][0]["repeated"] = []
        with self.assertRaises(ValueError):
            independent.audit([copy])
        copy = deepcopy(r)
        copy["arms"]["discover"]["attempts"][-1]["again"] = []
        with self.assertRaises(ValueError):
            independent.audit([copy])

    def test_replay_uses_only_selected_programs_and_unique_revisions(self):
        cases = [
            receipt(w, side)[0]
            for w, side in [
                (1, "control"),
                (1, "fault"),
                (2, "control"),
                (2, "fault"),
                (3, "fault"),
            ]
        ]
        sources, targets = transfer.select(cases, False)
        self.assertEqual(sources["number"]["source"], cases[0]["trial"]["key"])
        self.assertEqual(len(targets), 1)
        self.assertEqual(transfer.select(cases, True), ({}, {}))
        self.assertEqual(len(next(iter(targets.values()))), 2)
        case = transfer.compare(cases, False, 1)["targets"][0]
        self.assertEqual(case["clear_hits"], [0])
        self.assertEqual(case["red_hits"], [])
        self.assertEqual(case["cells"], 8)
        self.assertEqual(case["observed"][0]["binding"], cases[-1]["binding"])
        empty = deepcopy(cases[0])
        empty["arms"]["discover"]["investigations"] = []
        self.assertEqual(transfer.select([empty, *cases[1:]], False)[0]["number"]["programs"], [])

    def test_order_matched_ablation_prices_interventions_separately(self):
        r, v = receipt(1, "fault")
        for arm, factor in (("fixed", 1), ("discover", 4)):
            item = local.compare(r, arm)
            self.assertEqual(item["deployed"]["result"]["revision"], revision(v[arm]))
            self.assertTrue(item["size_first"]["result"]["pass"])
            self.assertTrue(item["changed_order"])
            self.assertLess(len(item["deployed"]["tried"]), len(item["size_first"]["tried"]))
            self.assertEqual(item["locating"], factor * 4)

    @unittest.skipUnless(INSTALLED, "needs release files")
    def test_broader_originals_by_matched_task(self):
        out = repository.calibration()
        self.assertEqual(
            {k for k, t in out.items() if repository.failures(t["fault"])},
            {"owners", "history", "notes", "rounds", "number", "reverse", "endings"},
        )
        self.assertEqual([k for k, t in out.items() if t["caller_only"]], ["owners"])
        counts = {k: sum(v["n"] for v in t["old"].values()) for k, t in out.items()}
        self.assertEqual(sum(n for k, n in counts.items() if project(k) == "CogniX"), 18)
        self.assertEqual(sum(n for k, n in counts.items() if project(k) != "CogniX"), 175)

    @unittest.skipUnless(INSTALLED, "needs release files")
    def test_each_suite_actually_calls_the_swapped_file(self):
        for k in ALL:
            if project(k) == "CogniX":
                continue
            files = get(k).base.copy()
            name = next(iter(files))
            files[
                name
            ] += "\nfor(const k of Object.keys(module.exports))module.exports[k]=function(){throw Error('unit unavailable');};"
            runs = run_all(k, files)
            self.assertTrue(runs and all(v["failed"] for v in runs.values()), k)


if __name__ == "__main__":
    unittest.main()
