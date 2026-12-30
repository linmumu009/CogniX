"""The added checks examine distinct caller obligations and never assign grades."""

from __future__ import annotations

from pathlib import Path
import unittest
from checks.engineering.origins import snapshot
from checks.engineering.witness import witness
from checks.engineering_edges import TURN, calibrate, restore, swap, examine
from engineering.runner import failures


class CallerChecks(unittest.TestCase):
    @unittest.skipUnless(
        (
            Path(__file__).resolve().parents[1] / "engineering/node_modules/quickjs-emscripten"
        ).is_dir(),
        "install the isolated engineering runtime for caller checks",
    )
    def test_counterexamples_are_distinct(self) -> None:
        c = calibrate()
        self.assertEqual(set(failures(c["rounds-1"]["reference"])), {"card_order", "quiz_order"})
        self.assertEqual(set(failures(c["merge-1"]["reference"])), {"colors_now_old"})
        self.assertEqual(
            set(failures(c["merge-2"]["reference"])), {"colors_now_old", "prefs_now_old"}
        )
        src = witness("queue", 0)
        self.assertEqual(restore(src), {"status": "unchanged"})
        broken = {
            **src,
            TURN: src[TURN].replace(
                "    delete previous.sessionId;",
                "    delete previous.sessionId;\n    previous.queuedTail=[];",
            ),
        }
        self.assertEqual(
            set(failures(examine("queue", 0, broken))), {"tail_array", "tail_item", "tail_value"}
        )
        fixed = restore(broken)
        self.assertEqual(fixed["status"], "restored")
        self.assertFalse(fixed["formal_bad"] or fixed["legacy_bad"] or failures(fixed["checks"]))
        self.assertEqual(swap(broken), src)

    def test_decline_ambiguous_edits(self) -> None:
        original = snapshot("queue")
        for code in ("", original[TURN] + original[TURN], "  function apply(  function followup("):
            damaged = {**original, TURN: code}
            self.assertIsNone(swap(damaged))
            self.assertEqual(restore(damaged), {"status": "ambiguous"})
        with self.assertRaises(ValueError):
            examine("unrelated", 0, {})


if __name__ == "__main__":
    unittest.main()
