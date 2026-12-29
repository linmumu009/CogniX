"""No desktop, no network. Simulated proposals are deliberately untrusted."""

from __future__ import annotations

from itertools import product
from unittest import TestCase

from checks.discovery import blind
from checks.discovery.performance import reference, structural
from checks.discovery.worlds import RELATIONS, environment
from discovery.abstraction import abstract
from discovery.features import Rule, component, export, fit, load_expr, value, variants
from discovery.learning import Laboratory
from discovery.record import Data, packet, reply


ADJ = ["any", ["and", "i1", "i2"]]


def both(x: str) -> int:
    return int("11" in x)


def starter() -> Data:
    return {
        "scope": "study",
        "criterion": "reading",
        "widths": [6, 7, 8],
        "price": 8,
        "budget": 250,
        "opportunity": 500,
        "calls": 2,
        "observations": [
            [x, both(x)] for n in (4, 5) for x in map("".join, product("01", repeat=n))
        ],
    }


class RepresentationTests(TestCase):
    def test_no_out_of_scope_or_executable_terms(self):
        e: object
        for e in [
            None,
            True,
            False,
            0,
            33,
            -33,
            1.0,
            {},
            "i1",
            "x",
            "j1",
            ["any", ["all", "i1"]],
            ["import", "os"],
            ["and", "i1", 2],
            ["not", 1, 1],
            ["any", "i9"],
            ["all", 1],
            ["odd", ["xor", "j0", "i2"]],
        ]:
            with self.subTest(e=e), self.assertRaises(ValueError):
                load_expr(e)

    def test_size_and_depth(self):
        e: object = 1
        for i in range(7):
            e = ["not", e]
        with self.assertRaises(ValueError):
            load_expr(e)
        e = 1
        for i in range(4):
            e = ["and", e, e]
        with self.assertRaises(ValueError):
            load_expr(e)

    def test_irregular_but_valid_syntax(self):
        e = load_expr(["odd", ["and", ["not", "j2"], ["xor", "i1", 1]]])
        self.assertEqual(e, load_expr(export(e)))
        with self.assertRaises(ValueError):
            value(e, "1")
        for x in map("".join, product("01", repeat=7)):
            self.assertEqual(
                value(e, x), sum(x[-i - 2] == "0" and x[i] != x[0] for i in range(6)) % 2
            )

    def test_reference_interpreter(self):
        for e in [
            ADJ,
            ["all", ["not", ["xor", "i1", "j1"]]],
            ["not", ["odd", ["or", "j3", "i2"]]],
            ["and", ["any", ["xor", "i2", 1]], ["all", ["or", "j1", "j3"]]],
        ]:
            r = Rule((load_expr(e),), (1, 0))
            ref = reference(r.describe())
            for x in map("".join, product("01", repeat=6)):
                self.assertEqual(ref(x), r.predict(x))

    def test_table_reification_for_every_nonconstant_truth_table(self):
        count = 0
        for n in (2, 3):
            for values in product((0, 1), repeat=2**n):
                if len(set(values)) < 2:
                    continue
                r = Rule(tuple(range(1, n + 1)), values)
                c = component(r)
                assert c
                self.assertEqual(
                    tuple(value(c, format(i, f"0{n}b")) for i in range(2**n)), values
                )
                count += 1
        self.assertEqual(count, 268)

    def test_cannot_promote_a_partial_or_constant_table(self):
        self.assertIsNone(fit({"00": 0, "01": 1, "10": 1}, (1, 2)))
        self.assertIsNone(fit({"00": 0, "11": 0}, (1, 2)))
        self.assertIsNone(fit({"00": 0, "11": 1}, (3,)))
        for tab in [(0, 0), (1,), (0, True)]:
            with self.assertRaises(ValueError):
                Rule((1,), tab)

    def test_shortest_variable_map(self):
        r = fit(
            {x: both(x) for x in map("".join, product("01", repeat=4))}, (load_expr(ADJ), 1, -1)
        )
        self.assertEqual(r, Rule((load_expr(ADJ),), (0, 1)))

    def test_translation_of_two_fixed_pairs(self):
        e = load_expr(["or", ["and", 1, 2], ["and", 2, 3]])
        self.assertIn(load_expr(ADJ), abstract((e,)))
        self.assertFalse(abstract((load_expr(["and", 1, 2]),)))

    def test_lifting_must_not_exceed_term_limits(self):
        roots = []
        for i in (1, 2):
            p: object = i
            for j in range(5):
                p = ["not", p]
            roots.append(load_expr(["xor", p, i + 1]))
        self.assertEqual(abstract(tuple(roots)), ())

    def test_subpattern_retains_its_binding(self):
        triple = load_expr(["any", ["and", "i3", ["and", "i1", "i2"]]])
        self.assertIn(load_expr(ADJ), variants(triple))
        self.assertTrue(all(load_expr(export(e)) == e for e in variants(triple)))

    def test_challenging_targets(self):
        for family, symbol in product(RELATIONS, "01"):
            self.assertTrue(all(structural(environment(family, symbol, 1)).values()))


class LaboratoryTests(TestCase):
    def test_proposal_is_never_an_answer(self):
        s = Laboratory(starter())
        q = s.decide()
        self.assertEqual(q["status"], "propose")
        self.assertTrue(q["gap"])
        s.receive({"ticket": q["ticket"], "result": {"proposals": [ADJ]}})
        self.assertIsNone(s.rule)
        q = s.decide()
        self.assertEqual(q["purpose"], "validate")
        self.assertEqual(q["cost"], 64)
        values = [both(x) for x in q["inputs"]]
        self.assertEqual(values, q["forecast"])
        s.receive({"ticket": q["ticket"], "values": values})
        self.assertEqual(s.result()["origin"], ["proposal"])
        self.assertEqual(s.result()["spent"], 72)
        self.assertEqual(s.result()["calls"], 1)
        self.assertEqual(
            s.result(), Laboratory(starter(), receipts=s.result()["receipts"]).result()
        )

    def test_bad_grammar_is_charged_but_not_used(self):
        s = Laboratory(starter())
        s.receive(
            {
                "ticket": s.decide()["ticket"],
                "result": {"proposals": [["any", 1], "i1", ["and", 2]]},
            }
        )
        self.assertEqual(s.result()["malformed"], 3)
        self.assertEqual(s.result()["reason"], "no_new_evidence")
        self.assertEqual(s.result()["spent"], 8)
        self.assertIsNone(s.rule)

    def test_no_retry_without_new_evidence(self):
        for result, reason in (
            ({"proposals": []}, "no_new_evidence"),
            ({"error": "timeout"}, "timeout"),
            ({"proposals": [1, 2]}, "no_new_evidence"),
        ):
            s = Laboratory(starter())
            s.receive({"ticket": s.decide()["ticket"], "result": result})
            self.assertEqual((s.result()["calls"], s.result()["reason"]), (1, reason))

    def test_failed_prediction_needs_a_new_experiment(self):
        s = Laboratory(starter())
        s.receive({"ticket": s.decide()["ticket"], "result": {"proposals": [ADJ]}})
        q = s.decide()
        values = q["forecast"].copy()
        values[0] ^= 1
        s.receive({"ticket": q["ticket"], "values": values})
        self.assertIsNone(s.rule)
        again = s.decide()
        self.assertEqual(again["status"], "propose")
        self.assertEqual(len(again["rows"]), 112)
        s.receive({"ticket": again["ticket"], "result": {"proposals": [ADJ]}})
        self.assertEqual(s.result()["reason"], "outside_search")

    def test_invalid_receipts_are_atomic(self):
        s = Laboratory(starter(), library=(load_expr(ADJ),))
        q = s.decide()
        for values in (None, [], [False] * 64, [1] * 63 + [2]):
            with self.assertRaises(ValueError):
                s.receive({"ticket": q["ticket"], "values": values})
            self.assertEqual(s.decide(), q)
        q["forecast"][0] ^= 1
        self.assertNotEqual(s.decide(), q)

    def test_unsupported_cells_cannot_be_skipped(self):
        s = Laboratory(starter())
        s.receive({"ticket": s.decide()["ticket"], "result": {"proposals": [ADJ]}})
        q = s.decide()
        values = q["forecast"]
        values[3] ^= 1
        s.receive({"ticket": q["ticket"], "values": values})
        self.assertIsNone(s.rule)
        self.assertEqual(s.decide()["reason"], "missing_cells")

    def test_refuse_without_a_funded_fresh_review(self):
        cases: list[tuple[Data, str]] = [
            ({"widths": []}, "no_independent_width"),
            ({"calls": 0}, "outside_search"),
            ({"budget": 71}, "budget"),
            ({"opportunity": 72}, "low_value"),
        ]
        for grant, why in cases:
            s = Laboratory({**starter(), **grant})
            self.assertEqual(s.decide()["reason"], why)
            self.assertEqual(s.decide()["spent"], 0)

    def test_single_class_history(self):
        s = Laboratory({**starter(), "observations": [["1101", 1], ["1011", 1]]})
        self.assertEqual(s.decide()["reason"], "one_outcome")

    def test_indistinguishable_past_and_disagreeing_futures(self):
        report = blind.run()
        self.assertEqual(report["mirror"]["origin"], ["derived"])
        self.assertEqual(report["fixed"]["failures"], [1, 0])
        self.assertEqual(report["challenge"]["input"], "00001000")

    def test_packets_and_replies_are_bounded(self):
        for rows in (
            [],
            [["1", 1], ["1", 1]],
            [["0", False]],
            [["n", 0]],
            [["1", 0, "context"]],
            [["1" * 33, 1]],
        ):
            with self.assertRaises(ValueError):
                packet(rows)
        bad: list[Data] = [
            {"error": "secret"},
            {"proposals": [ADJ] * 9},
            {"proposals": ["text"]},
            {"proposals": [True]},
            {"proposals": [], "output_tokens": -1},
            {"proposals": [], "url": "x"},
            {"proposals": [], "error": "input"},
        ]
        for result in bad:
            with self.assertRaises(ValueError):
                reply(result)
