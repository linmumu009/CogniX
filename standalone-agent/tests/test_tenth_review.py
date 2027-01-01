"""Accountability checks with no dependence on real answers or external clients."""
from __future__ import annotations
from copy import deepcopy
from itertools import product
import unittest
from checks.tenth.design import Trial, execute
from checks.tenth.smoke import edits
from checks.tenth.sources import tree
from checks.tenth_review.account import inspect_call, cost
from checks.tenth_review.paired import symmetric_tail, paired
from checks.tenth_review.grading import moments
from checks.tenth_review.replay import one
from checks.tenth_review.coverage import classify
from integrated_agent.runtime import Runtime
from discovery.record import digest


class Fixed:
    def __init__(self, h):
        self.h = h

    def ask(self, key, stage, j, q):
        d = dict(
            request=digest(q),
            work=digest(q["input"]),
            context=digest(""),
            run=key,
            stage=stage,
            turn=j,
            contract="mock",
            chars=0,
        )
        p = dict(op="apply", edits=edits(tree(self.h), tree(self.h, True)))
        return dict(
            debit=d,
            shared=False,
            reply=dict(plan=p, input_tokens=50, output_tokens=25, total_tokens=75),
            us=123,
        )


class ReviewTest(unittest.TestCase):
    def test_actual_replay_with_cut_and_changed_answer(self):
        spec = Trial(1, 1, 1, "cdd37e4", False, "independent")
        row = execute(spec, Fixed(spec.h), Runtime())
        self.assertTrue(row["stages"][0]["ready"])
        self.assertEqual(len(list(moments(row))), 1)
        result = one((spec, row))
        self.assertEqual((result["questions"], result["writes"]), (1, 2))
        broken = deepcopy(row)
        broken["stages"][0]["calls"][0]["debit"]["request"] = "changed"
        with self.assertRaises(ValueError):
            one((spec, broken))
        broken = deepcopy(row)
        broken["stages"][0]["tests"][0]["binding"] = "changed"
        with self.assertRaises(ValueError):
            list(moments(broken))

    def test_recovery_table_and_replay_a_stalled_real_writer(self):
        from checks.tenth_review.handoff import complete, equivalence, events, move

        self.assertEqual(len(equivalence()), 40)
        self.assertEqual(move("unknown", 1), "stop")
        self.assertEqual(move("written", 1), "verify")
        self.assertEqual(move("partial", 1), "retry")
        spec = Trial(1, 1, 1, "cdd37e4", False, "no-resume")
        rt = Runtime()
        row = execute(spec, Fixed(spec.h), rt)
        (item,) = events(row)
        self.assertFalse(item["closed"])
        self.assertEqual(item["rejected"], 5)
        self.assertEqual(item["cost"]["calls"], 5)
        restored, f = complete(row, spec, item, rt)
        self.assertEqual(f, tree(spec.h, True))
        self.assertEqual(restored["steps"], [["status", "partial"], ["retry", "submitted"]])
        self.assertTrue(row["pending"])
        bad = deepcopy(row)
        bad["stages"][0]["actions"][item["action"]]["response"] = "different"
        with self.assertRaises(ValueError):
            complete(bad, spec, item, rt)

    def test_distinguish_reread_after_recheck_from_refresh_after_patch(self):
        from checks.tenth_review.mechanisms import refresh_paths, used

        r = {
            "stages": [
                {"decisions": [{"why": "locate"}], "actions": []},
                {
                    "decisions": [
                        {"why": k} for k in ["revalidate", "locate", "propose", "refresh"]
                    ],
                    "actions": [{"status": k} for k in ["failed", "read", "failed", "read"]],
                },
            ]
        }
        self.assertEqual(refresh_paths(r), {"after_recheck": 1, "changed_files": 1})
        r["stages"][1]["decisions"] = r["stages"][1]["decisions"][:2]
        self.assertTrue(used(r, {"trial": {"arm": "no-refresh"}}))
        r["stages"].pop()
        self.assertFalse(used(r, {"trial": {"arm": "no-refresh"}}))

    def test_location_diagnostic_matches_verified_lines_and_insertion_boundaries(self):
        from checks.tenth_review.reading import locations, lines, source, analyze_one

        before = {"a": "a\nb\nc\n"}
        after = {"a": "q\na\nb\nz\n"}
        self.assertEqual(list(locations(before, after)), [{("a", 1)}, {("a", 3)}])
        idx, _ = source("cdd37e4")
        with self.assertRaises(ValueError):
            list(lines(idx, idx.label(idx.names[0]) + "\n1|other"))
        spec = Trial(1, 1, 1, "cdd37e4", False, "independent")
        row = execute(spec, Fixed(spec.h), Runtime())
        item = analyze_one(row)
        self.assertTrue(item["proposed"])
        self.assertGreater(item["shown"], 0)
        self.assertEqual(item["initial_hits"], item["final_hits"])
        row["stages"][0]["actions"][0]["response"] = "different"
        with self.assertRaises(ValueError):
            analyze_one(row)

    def test_second_edit_has_matching_failures_and_distinct_histories(self):
        from checks.tenth_review import second_edit as m

        rt = Runtime()
        t = Trial(14, 1, 1, "cdd37e4", False, "independent")
        parent = execute(t, Fixed(t.h), rt)
        self.assertEqual(len(m.order()), 64)
        self.assertEqual(len({v["key"] for v in m.order()}), 64)
        starts = set()
        lengths = {}

        class Stop:
            def ask(self, key, stage, index, q):
                return {"reply": {"end": "stop"}}

        for spec in m.order():
            if spec["origin"] != t.key or spec["rep"] != 1:
                continue
            r = m.execute(spec, parent, Stop(), rt)
            (s,) = r["stages"]
            self.assertEqual(s["actions"][1]["status"], "failed")
            starts.add(digest(s["actions"][:2]))
            lengths[spec["arm"]] = [c["kept"] for c in s["calls"]]
        self.assertEqual(len(starts), 1)
        self.assertEqual(
            lengths, {"independent": [2], "no-refresh": [1], "no-compact": [3], "no-repair": []}
        )

    def test_second_edit_ledger_rejects_early_finish_and_foreign_credit(self):
        from checks.tenth_review import second_edit as m

        t = m.order()[0]

        def fake(cap):
            cfg = {"call_cap": cap, "token_stop": 11}
            code = digest(cfg)
            d = dict(contract=code, turn=0, stage=1, request="abc", run=t["key"])
            c = dict(debit=d, shared=False, reply=dict(end="stop", total_tokens=10), us=100)
            r = {"trial": t, "contract": code, "stages": [{"calls": [c], "actions": []}]}
            return [r], cfg

        self.assertEqual(len(m.audit(*fake(1))), 1)
        with self.assertRaises(ValueError):
            m.audit(*fake(2))
        rows, cfg = fake(1)
        rows[0]["stages"][0]["calls"][0]["shared"] = True
        with self.assertRaises(ValueError):
            m.audit(rows, cfg)

    def test_proposal_order_restoration_preserves_all_values_and_unknown_keys_are_rejected(self):
        import json
        from checks.tenth_review.second_order import keys, arrange, wire_hash

        natural = {
            "op": "apply",
            "edits": [{"text": "xyz", "to": 1, "from": 1, "file": 2}],
            "files": [2],
        }
        frozen = json.loads(json.dumps(natural, sort_keys=True))
        self.assertEqual(digest(natural), digest(frozen))
        self.assertNotEqual(wire_hash(natural), wire_hash(frozen))
        order = list(keys(natural))
        self.assertEqual(wire_hash(arrange(frozen, order)), wire_hash(natural))
        for invalid in (
            [],
            [["op", "files", "files"]],
            order + [[]],
            order[:1],
            order[:1] + [["file", "text", "x", "from"]],
        ):
            with self.assertRaises(ValueError):
                arrange(frozen, invalid)

    def test_boundary_challenge_never_counts_unconfirmed_differences(self):
        from checks.tenth_review.boundary import cases
        from checks.tenth_review.boundary_review import compare

        batch = cases()
        self.assertEqual(len(batch), 16)
        self.assertEqual(sum(len(v[0]) for v in batch.values()), 384)
        r = compare(
            ([{"value": 42}] * 4, {"2": "limit"}),
            ([{"value": 42}, {"value": 7}, {"value": 2}, {"error": "exception"}], {}),
        )
        self.assertEqual(r["different"], [1])
        self.assertEqual(r["unconfirmed"], [2, 3])
        self.assertEqual(r["actual"], {"1": {"value": 42}})

    def test_full_charge_includes_failed_proposals(self):
        a = dict(
            debit={"turn": 0, "contract": "mock"},
            us=150,
            reply=dict(error="length", input_tokens=30, output_tokens=10, total_tokens=40),
        )
        b = dict(debit={"turn": 1, "contract": "mock"}, us=130, reply=dict(error="bridge"))
        inspect_call(a, "mock")
        inspect_call(b, "mock")
        c = cost([a, b])
        self.assertEqual((c["calls"], c["total_tokens"], c["unmetered"]), (2, 40, 1))
        a["reply"]["total_tokens"] = 45
        with self.assertRaises(ValueError):
            inspect_call(a, "mock")

    def test_marker_cannot_synthesize_an_answer_or_close_other_requests(self):
        import json
        from checks.tenth_review.interruption import META, marker

        data = json.loads(META.read_bytes())
        item = data["marker"]
        self.assertEqual(marker(item["debit"]), item)
        self.assertEqual(
            item["reply"], {"error": "interrupted_no_receipt", "origin": "local_gap_marker"}
        )
        self.assertEqual(cost([item])["unmetered"], 1)
        for change in ({"stage": 0}, {"turn": 0}, {"request": "different"}):
            with self.assertRaises(ValueError):
                marker(item["debit"] | change)

    def test_explanations(self):
        for state, args in {
            "false_hold": (True, True, True, True),
            "released_good": (True, False, True, True),
            "caught": (False, True, True, True),
            "out_of_domain": (False, False, False, False),
            "no_authority": (False, False, True, False),
            "missed_probe": (False, False, True, True),
        }.items():
            self.assertEqual(classify(*args), state)

    def test_sign_symmetry_is_clustered(self):
        for vals in ([1, 2, 0, -1], [3, -2, 5, 2, -1], [1] * 6, []):
            self.assertEqual(
                symmetric_tail(vals),
                sum(
                    abs(sum(q * v for q, v in zip(signs, vals))) >= abs(sum(vals))
                    for signs in product((-1, 1), repeat=len(vals))
                )
                / 2 ** len(vals),
            )

    def test_comparison_direction(self):
        rows = []
        for j, (a, b) in enumerate([(1, 1), (0, 1), (0, 0), (1, 0), (1, 0)]):
            for name, ok in [("independent", a), ("other", b)]:
                rows.append(
                    dict(
                        block=j,
                        arm=name,
                        h=str(j // 2),
                        project="x",
                        opening=False,
                        ok=ok,
                        calls=2,
                        total_tokens=100,
                        escaped=0,
                        tools=4,
                        tests=5,
                        wall_us=1200,
                    )
                )
        pair = paired(rows, "other")
        self.assertEqual(pair["wins"], [3, 4])
        self.assertEqual(pair["losses"], [1])
        self.assertEqual(pair["ok"]["delta"], 1)
        self.assertEqual(pair["ok"]["tasks"], {"0": -1, "1": 1, "2": 1})

    def test_reduced_controller_keeps_required_checks_and_stops_on_question_drift(self):
        from checks.tenth_review.reduced import Reduced, compare
        from checks.tenth_review.replay import Answers

        spec = Trial(1, 1, 1, "cdd37e4", False, "independent")
        rt = Runtime()
        original = execute(spec, Fixed(spec.h), rt)
        replay = execute(spec, Answers(original), rt, Reduced)
        compare(original, replay)
        self.assertTrue(original["stages"][0]["tests"][0]["probes"])
        self.assertFalse(replay["stages"][0]["tests"][0]["probes"])
        for field in ("version", "authority", "ready"):
            shifted = deepcopy(replay)
            shifted["stages"][0][field] = None
            with self.assertRaises(ValueError):
                compare(original, shifted)
        shifted = deepcopy(replay)
        shifted["stages"][0]["tests"][0]["mandatory"].pop()
        with self.assertRaises(ValueError):
            compare(original, shifted)
        original["stages"][0]["calls"][0]["debit"]["request"] = "wrong question"
        with self.assertRaises(ValueError):
            execute(spec, Answers(original), rt, Reduced)

    def test_increased_visibility_is_independent_of_permission(self):
        from checks.tenth.tickets import steps
        from checks.tenth_review.callers import TASKS, additions
        from integrated_agent.review import license_change
        from premise_agent.domain import accepts

        before = {"value": {"result": {"text": "kept"}}}
        after = {"value": {"result": {"text": "changed"}}}
        for h in TASKS:
            xs, opened, authorized = additions(h)
            original = steps(h)[-1]
            self.assertEqual(authorized.tests, original.tests)
            self.assertEqual(opened.surface.programs(xs), authorized.surface.programs(xs))
            self.assertNotEqual(opened.binding(), authorized.binding())
            for x in xs:
                self.assertFalse(accepts(original.surface.spec, x))
                self.assertEqual(
                    license_change(opened.surface, x, before, after)["verdict"], "open"
                )
                self.assertEqual(
                    license_change(authorized.surface, x, before, after)["verdict"], "veto"
                )
                self.assertEqual(
                    license_change(authorized.surface, x, after, after)["verdict"], "no_veto"
                )
