"""Check the distinction between matched measurements and the cost scenario."""
from __future__ import annotations

import unittest
from checks.engineering_diagnosis import (
    accounting,
    same_work,
    decisions,
    sensitivity,
    next_page,
    paging,
    variability,
    first_view,
)


def call(arm: str, work: str, start: int, shared: bool = False) -> dict:
    return {
        "arm": arm,
        "key": arm,
        "work": work,
        "sample": 1,
        "stage": 0,
        "in": start,
        "total": start + 5,
        "out": 5,
        "chars": 0 if shared else 100,
        "context": "same" if shared else arm,
        "request": work if shared else arm + work,
        "action": "same",
        "kind": "patch",
        "repeat": False,
        "exact": False,
        "service_ms": 250,
        "bridge_us": 310000,
    }


class Diagnostics(unittest.TestCase):
    def test_no_extra_power_with_current_inputs(self) -> None:
        self.assertEqual(decisions(), 162)

    def test_paging_stops_at_one_different_argument(self) -> None:
        self.assertIsNone(
            next_page("1 x.js (100 lines)\n15|[lines 12..35 omitted, use read with start=12]")
        )
        raw: dict = {
            "trial": {"inline": True, "name": "queue", "key": "queue"},
            "stages": [
                {
                    "events": [
                        {"plan": {"op": "read", "files": [1], "start": a}} for a in [128, 246]
                    ],
                    "calls": [{"at": i, "reply": {"total_tokens": 10}} for i in range(2)],
                }
            ],
        }
        self.assertEqual((paging(raw) or {})["tokens_in_prefix"], 10)
        raw["stages"][0]["events"][1]["plan"]["start"] = 247
        self.assertEqual((paging(raw) or {})["tokens_in_prefix"], 20)
        raw["stages"][0]["events"][0]["plan"]["start"] = 120
        self.assertEqual((paging(raw) or {})["tokens_in_prefix"], 0)

    def test_only_match_exact_evidence_in_one_block(self) -> None:
        calls = [
            call("plain", "a", 8, True),
            call("codex", "a", 21),
            call("independent", "a", 8, True),
            {**call("plain", "b", 8, True), "sample": 2},
            call("codex", "b", 21),
        ]
        c = same_work(calls, "codex")
        self.assertEqual((c["matched"], c["input_gaps"], c["same_full_request"]), (1, {"13": 1}, 0))
        a = same_work(calls, "independent")
        self.assertEqual((a["same_full_request"], a["same_patch"]), (1, 1))
        with self.assertRaises(ValueError):
            same_work(calls + [calls[0]], "codex")

    def test_preamble_does_not_double_count_replaceable_requests(self) -> None:
        calls = [{**call("codex", "a", 25), "exact": True, "kind": "read"}, call("codex", "b", 44)]
        trials = [
            dict(
                key="codex",
                elapsed_us=840000,
                tool_us=110000,
                public=True,
                verified=True,
                compatible=False,
                **{"pass": True},
            )
        ]
        r = accounting(trials, calls, 15)
        self.assertEqual(
            r["estimate"],
            dict(
                exact_commands=30,
                remaining_preamble=15,
                remaining_work_input=29,
                remaining_output=5,
            ),
        )
        self.assertEqual(r["timing_us"]["remaining"], 110000)
        self.assertEqual(r["qualified_with_compatibility"], 0)
        calls[1]["in"] = None
        self.assertIsNone(accounting(trials, calls, 15)["estimate"])

    def test_shared_success_conditioning(self) -> None:
        rows = [
            {
                "block": b,
                "name": "search",
                "arm": arm,
                "pass": arm == "independent" or b == 1,
                "requests": n,
                "total_tokens": n,
                "elapsed_us": n,
                "commands": n,
            }
            for b in (1, 2)
            for arm, n in (("independent", 1), ("plain", 2))
        ]
        r = sensitivity(rows, "plain")
        self.assertEqual(r["common_pass"], 1)
        self.assertEqual(r["requests"]["lower"], 1)
        self.assertEqual(r["excluding_one_task"]["search"]["tokens_saved"], 0)

    def test_compare_before_the_first_action_with_source(self) -> None:
        rows = [
            {
                "arm": a,
                "name": "search",
                "inline": False,
                "repeat": r,
                "key": k,
                "pass": k != "p",
                "parts": [{"first": k != "p", "pass": k != "p"}],
            }
            for a, r, k in (
                ("independent", False, "i"),
                ("plain", False, "p"),
                ("independent", True, "j"),
            )
        ]

        def ready(t: dict) -> dict:
            read = {"at": 0, "debit": {"request": "no-source"}}
            answer: dict = {
                "at": 1,
                "debit": {"request": "other" if t["repeat"] else "same"},
                "reply": {"error": "timeout"}
                if t["key"] == "p"
                else {"plan": {"op": "read"}, "output_tokens": 50},
                "us": 452,
            }
            return {
                "trial": t,
                "stages": [{"calls": [read, answer], "events": [{"status": "read"}]}],
            }

        data = [ready(r) for r in rows]
        v = variability(rows, data, "plain")
        self.assertEqual((v["matched"], v["both_commands"], v["stage_change"]), (1, 0, 1))
        self.assertIsNone(v["median_abs_gap"])
        self.assertEqual(variability(rows, data, "independent")["matched"], 0)
        data[1]["stages"][0]["events"] = []
        self.assertIsNone(first_view(data[1]))
        self.assertEqual(variability(rows, data, "plain")["matched"], 0)


if __name__ == "__main__":
    unittest.main()
