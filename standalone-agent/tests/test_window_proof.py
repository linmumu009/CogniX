"""Check the boundary between a correct local truth table and a correct extension."""

from itertools import product
from unittest import TestCase

from checks.relations.cases import truth
from checks.short_tables.trials import law
from checks.window_proof import INITIAL, WORDS, prove_case, prove_scan, reduction, run, step


class WindowProof(TestCase):
    def test_transition_definitions_match_independent_counts(self):
        for n in range(9):
            for bits in product((0, 1), repeat=n):
                expected = {
                    "any": int(1 in bits),
                    "all": int(0 not in bits),
                    "odd": sum(bits) % 2,
                    "even": int(bits.count(0) % 2 == 0),
                }
                for mode, result in expected.items():
                    state = INITIAL[mode]
                    for bit in bits:
                        state = step(mode, state, bit)
                    self.assertEqual(state, result)

    def test_all_published_and_only_published(self):
        self.assertEqual(
            run(),
            dict(
                rules=77,
                model_gains=3,
                unlearned=5,
                new_tables=64,
                endpoint_checks=64,
                initial_states=103,
                transitions=3296,
            ),
        )

    def test_same_four_bit_table_wrong_extension(self):
        # The last bit of the only window determines all three answers on width four.
        code = sum(1 << i for i, word in enumerate(WORDS) if word[-1] == "1")
        self.assertTrue(all(law(code, "any")(w) == law(code, "odd")(w) for w in WORDS))
        self.assertNotEqual(law(code, "any")("00011"), law(code, "odd")("00011"))
        prove_scan(["any", "i4"], [0, 1], "any", code)
        prove_scan(["all", ["not", "i4"]], [1, 0], "any", code)
        with self.assertRaisesRegex(AssertionError, "failed transition"):
            prove_scan(["odd", "i4"], [0, 1], "any", code)
        with self.assertRaisesRegex(AssertionError, "initial state"):
            prove_scan(["all", "i4"], [0, 1], "any", code)

    def test_no_unproved_length_or_location_assumptions(self):
        with self.assertRaisesRegex(AssertionError, "window size"):
            prove_scan(["any", "i3"], [0, 1], "any", 1234)
        for bad in ("i5", "j1", -1):
            with self.assertRaisesRegex(AssertionError, "outside"):
                prove_scan(["any", ["or", "i4", bad]], [0, 1], "any", 1234)
        with self.assertRaisesRegex(AssertionError, "outside"):
            prove_case({"features": [3], "table": [0, 1]}, "lex_edges", 0)
        with self.assertRaisesRegex(AssertionError, "different endpoint"):
            prove_case({"features": [1], "table": [0, 1]}, "lex_edges", 1)

    def test_reference_reductions_include_both_output_directions(self):
        for side in (0, 1):
            families = ("turn", "selector_scan", "guarded_vote", "ordered_scan")
            pairs = [
                (truth(k, side), law(code, mode))
                for k in families
                for mode, code in [reduction(k, side)]
            ]
            mixed = truth("mixed", side)
            for length in range(4, 11):
                for digits in product("01", repeat=length):
                    x = "".join(digits)
                    for original, reduced in pairs:
                        self.assertEqual(original(x), reduced(x))
                    token = "0110" if side else "1001"
                    expected = int(x[1] == x[-2]) ^ side ^ int(token in x)
                    self.assertEqual(mixed(x), expected)
