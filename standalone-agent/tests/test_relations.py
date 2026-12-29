"""Short questions, proper transfer, failure paths and independent evidence."""

from itertools import product
from pathlib import Path
from random import Random
from typing import Any
from unittest import TestCase
from unittest.mock import MagicMock, patch

from checks.discovery.performance import Tape, reference
from checks.discovery.worlds import Law, project
from checks.relations.cases import truth
from checks.relations.score import Questions
from checks.synthesis.novel import truth as earlier
from discovery.agent import Agent
from discovery.features import export, fit, load_expr, value, window
from discovery.record import Data, digest
from relations.agent import work
from relations.pairs import Basis, Rows, add, separate, vocabulary
from relations.proposer import Focus
from relations.tiles import compact, compile_tile, contract, factor


def samples(f: Law, start: int = 4, stop: int = 5) -> Rows:
    return [
        [x, f(x)] for n in range(start, stop + 1) for x in map("".join, product("01", repeat=n))
    ]


def brief() -> Data:
    return project(Random(891), "opaque", funded=True, count=12)


def adviser() -> MagicMock:
    m = MagicMock()
    m.ask.return_value = {"proposals": [["or", ["and", 2, 3], ["and", 4, ["or", 2, 3]]]]}
    return m


class Combinations(TestCase):
    def test_every_supported_table_of_two_independent_binary_columns(self):
        for ones in range(1, 15):
            data = samples(lambda x: (ones >> int(x[:2], 2)) & 1, 3, 3)
            subset: Basis = {}
            add(subset, data, [1, 2])
            keys, _ = separate(data, subset)
            self.assertTrue(keys)
            self.assertIsNotNone(fit({x: y for x, y in data}, tuple(map(load_expr, keys))))
        # Without the 11 cell the two observed positives cannot license an XOR table.
        data = [["00", 0], ["01", 1], ["10", 1]]
        subset = {}
        add(subset, data, [1, 2])
        self.assertFalse(separate(data, subset)[0])
        self.assertEqual(separate([["0", 1], ["1", 1]], {1: 1}), ([], 0))

    def test_old_blind_spots_need_no_model(self):
        for k in ("two_ends", "sandwich", "bookends", "parity"):
            for side in range(2):
                f = earlier(k, str(side), side)
                paid = samples(f)
                roots, _ = separate(paid, vocabulary(paid))
                rule = fit({x: y for x, y in paid}, tuple(map(load_expr, roots)))
                assert rule is not None
                independent = reference(rule.describe())
                self.assertTrue(all(independent(x) == y for x, y in samples(f, 7, 9)))

    def test_de_morgan_rewrites_are_bounded_and_equivalent(self):
        rng = Random(41)

        def generate(n: int) -> Any:
            if not n:
                return rng.randint(1, 4)
            return [rng.choice(("xor", "and", "or")), ["not", generate(n - 1)], generate(n - 1)]

        for _ in range(80):
            e = load_expr(generate(3))
            for neg in (False, True):
                small = compact(e, neg)
                if small is not None:
                    combined = load_expr(["not", export(small)])
                    for x in map("".join, product("01", repeat=4)):
                        self.assertEqual(value(e, x) ^ int(neg), 1 - value(combined, x))
        self.assertIsNone(compact(load_expr(["xor", 1, 2]), False, 0))

    def test_contraction_needs_measured_cross_length_support(self):
        f = truth("guarded_vote", 0)
        rows = samples(f)
        self.assertIsNotNone(contract(rows))
        self.assertIsNone(contract(rows[:16]))
        self.assertIsNone(contract(rows[1:]))
        self.assertIsNone(contract([[x, 0] for x, _ in rows]))
        rows[-1][1] ^= 1
        self.assertIsNone(contract(rows))

    def test_unused_last_position_does_not_add_an_offset(self):
        for op in ("any", "all", "odd", "even"):

            def f(x: str) -> int:
                a = x[:-2]
                return int(
                    {
                        "any": "1" in a,
                        "all": "0" not in a,
                        "odd": a.count("1") % 2,
                        "even": 1 - a.count("0") % 2,
                    }[op]
                )

            rows = samples(f, 3, 5)
            t = contract(rows)
            assert t
            self.assertEqual(t.folds, (op,))
            for term in (load_expr(1), load_expr(["not", 1])):
                raised = compile_tile(t, rows, [term])
                self.assertTrue(raised)
                for expr in map(load_expr, raised):
                    self.assertEqual(window(expr), 3)
                    signs = {value(expr, x) ^ y for x, y in samples(f, 3, 9)}
                    self.assertEqual(len(signs), 1)

    def test_data_driven_width_changes_without_a_family_identifier(self):
        for n in range(2, 7):

            def f(x: str) -> int:
                return int(any(x[i] == x[i + n - 1] for i in range(len(x) - n + 1)))

            rows = samples(f, n, n) + samples(f, n + 1, n + 1)[:80]
            t = contract(rows)
            assert t
            self.assertEqual(t.length, n)
            self.assertTrue(compile_tile(t, rows, [load_expr(["xor", 1, -1])]))

    def test_invalid_or_partial_words_do_not_pass_as_a_rule(self):
        rows = samples(truth("guarded_vote", 0))
        tile = contract(rows)
        assert tile
        invalid: list[list[Any]] = [[], [1], ["i1"], [32], [["any", 1]]]
        for proposals in invalid:
            self.assertFalse(factor(tile, rows, proposals))


class Advice(TestCase):
    def test_only_measured_rows_and_a_partial_term_can_suffice(self):
        f = truth("guarded_vote", 0)
        paid = samples(f)
        mock = adviser()
        source = Focus(mock)
        response = source.ask("opaque", "request", paid)
        name, ticket, payload = mock.ask.call_args.args
        self.assertEqual(name, "opaque")
        self.assertNotEqual(ticket, "request")
        self.assertEqual(payload, paid[:16])
        self.assertEqual(digest(payload), source.history[0]["payload"])
        self.assertEqual(source.history[0]["source"], "assisted_scan")
        self.assertNotEqual(response["proposals"], mock.ask.return_value["proposals"])
        for e in response["proposals"]:
            self.assertEqual(len({value(load_expr(e), x) ^ y for x, y in samples(f, 6, 9)}), 1)
        payload[0][1] ^= 1
        self.assertEqual(paid, samples(f))

    def test_guard_rejects_relabeling_and_repeated_payment(self):
        m = adviser()
        f = truth("guarded_vote", 0)
        rows = samples(f)
        q = Questions(Tape(m), f)
        for bad in (rows, rows[:15], [[x, y ^ 1] for x, y in rows[:16]]):
            with self.assertRaises(AssertionError):
                q.ask("x", "y", bad)
        m.ask.assert_not_called()
        q.ask("x", "y", rows[:16])
        with self.assertRaises(AssertionError):
            q.ask("x", "y", rows[:16])
        m.ask.assert_called_once()

    def test_explicit_desktop_permission_does_not_require_a_call(self):
        f = truth("mixed", 1)
        with patch("discovery.online.connection", side_effect=AssertionError):
            r = work(Agent(), brief(), lambda kind, scope, key, x: f(x), ledger=Path("never-open"))
        self.assertEqual(r["decision"]["requested"], 0)
        self.assertEqual(r["sources"][0]["source"], "mixed")
        self.assertEqual(r["decision"]["total"] - r["decision"]["net_cost"], 8)

    def test_failed_and_false_suggestions_cannot_lower_verification(self):
        f = truth("guarded_vote", 0)
        for response in ({"error": "incomplete"}, {"proposals": [["xor", 1, 2]]}):
            mock = adviser()
            mock.ask.return_value = response
            r = work(Agent(), brief(), lambda kind, scope, key, x: f(x), provider=mock)
            self.assertEqual(r["decision"]["status"], "settled")
            self.assertIsNone(r["decision"]["tested"])
            self.assertEqual(r["decision"]["requested"], 1)
            self.assertEqual(r["decision"]["net_cost"], r["decision"]["total"])
            mock.ask.assert_called_once()

    def test_counterexample_on_the_next_width_prevents_publication(self):
        f = truth("guarded_vote", 0)

        def measure(kind: str, scope: str, key: str, x: str) -> int:
            return f(x) ^ int(x == "000000")

        spec = brief()
        spec["study"]["calls"] = 1
        result = work(Agent(), spec, measure, provider=adviser())
        d = result["decision"]
        self.assertIsNone(d["tested"])
        self.assertTrue(any(q.get("purpose") == "validate" for q in d["history"]))
        self.assertEqual(d["status"], "settled")

    def test_replay_binds_all_inputs_and_cannot_request_another_model(self):
        f = truth("guarded_vote", 0)
        a = Agent()
        provider = Tape(adviser())
        spec = brief()

        def observe(phase: str, scope: str, item: str, x: str) -> int:
            return f(x)

        r = work(a, spec, observe, provider=provider)
        self.assertEqual(r["decision"]["requested"], 1)
        self.assertIsNotNone(r["decision"]["tested"])
        b = Agent.load(a.export())
        self.assertEqual(b.version, a.version)
        copy = Tape(saved=provider.entries)
        self.assertEqual(work(Agent(), spec, observe, provider=copy), r)
        self.assertEqual(copy.report(), provider.report())
        with self.assertRaises(ValueError):
            work(b, spec, observe, ledger=Path("never-open"), provider=provider)
