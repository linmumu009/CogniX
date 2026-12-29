"""New proposal sources. Local success must not touch the desktop."""

from __future__ import annotations

from contextlib import redirect_stdout
from io import StringIO
from itertools import product
from pathlib import Path
from random import Random
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import MagicMock, patch

from checks.discovery.performance import reference
from checks.discovery.worlds import project
from checks.synthesis.novel import truth
from decision_agent.model import parse_json
from discovery.agent import Agent
from discovery.features import load_expr, value
from discovery.record import Data, load, save
from synthesis.__main__ import main
from synthesis.agent import work
from synthesis.patterns import columns, discover, expression
from synthesis.projection import Selective, lift, reduction, transport
from synthesis.proposer import Proposals


def examples(kind: str) -> list[list]:
    f = truth(kind, "0", 0)
    return [[x, f(x)] for n in (4, 5) for x in map("".join, product("01", repeat=n))]


def demo() -> Data:
    return project(Random(11), "anonymous", funded=True, count=12)


class SynthesisTests(TestCase):
    def test_masks_match_all_windows_including_overlap(self):
        rows = examples("overlap")
        for aggregate, mask in zip(("any", "odd"), columns(rows)):
            for word, flags in mask.items():
                expr = expression(word, aggregate)
                self.assertEqual(flags, sum(value(expr, x) << k for k, (x, y) in enumerate(rows)))

    def test_parity_and_two_motifs(self):
        single, _ = discover(examples("overlap"))
        self.assertEqual(single[0][0], "odd")
        self.assertFalse(discover(examples("zigzag"))[0])
        self.assertEqual(len(discover(examples("zigzag"), combine_two=True)[0]), 2)

    def test_projection_is_refused_when_any_paid_example_disagrees(self):
        rows = examples("echo")
        self.assertEqual(reduction(rows), (4, 2))
        self.assertIsNone(reduction(rows[1:]))
        rows[-1][1] ^= 1
        self.assertIsNone(reduction(rows))

    def test_unrolled_binding_on_every_cut(self):
        for e in [
            ["any", ["and", "i1", "i2"]],
            ["odd", ["xor", "i2", "j1"]],
            ["all", ["or", "i1", -1]],
            ["xor", 1, -1],
        ]:
            expr = load_expr(e)
            for i in range(5):
                lifted = load_expr(lift(expr, 4, i))
                for x in map("".join, product("01", repeat=7)):
                    self.assertEqual(value(lifted, x), value(expr, x[:i] + x[len(x) - 4 + i :]))

    def test_transport_cannot_turn_error_into_evidence(self):
        self.assertEqual(transport({"error": "incomplete"}, 4, 2), {"error": "incomplete"})
        self.assertEqual(
            transport({"proposals": [["xor", 2, 3]]}, 4, 2)["proposals"][0], ["xor", -2, 2]
        )

    def test_compressed_prompt_is_a_subset_of_observed_rows(self):
        provider = MagicMock()
        provider.ask.return_value = {"proposals": [["xor", 1, 2], ["xor", 3, 4]]}
        broker = Selective(provider)
        rows = examples("two_ends")
        broker.ask("task", "outer", rows)
        name, inner, sent = provider.ask.call_args.args
        self.assertEqual(name, "task")
        self.assertNotEqual(inner, "outer")
        self.assertEqual(sent, rows[:16])
        self.assertEqual(broker.history[0]["sent"], 16)

    def test_no_connection_for_locally_solvable_problem(self):
        for kind in ("island", "zigzag", "overlap", "echo", "edge_run"):
            with self.subTest(kind=kind), patch(
                "discovery.online.connection", side_effect=AssertionError
            ):
                a = Agent()
                f = truth(kind, "0", 0)
                out = work(
                    a, demo(), lambda kind, scope, item, x: f(x), ledger=Path("must-not-open")
                )
                d = out["decision"]
                self.assertEqual(d["requested"], 0)
                self.assertEqual(d["total"] - d["net_cost"], 8)
                self.assertEqual(d["status"], "settled")
                self.assertFalse(d["retired"])
                r = reference(d["tested"])
                self.assertTrue(all(r(x) == f(x) for x in map("".join, product("01", repeat=9))))
                self.assertEqual(Agent.load(a.export()).version, a.version)

    def test_deliberately_incomplete_attempt_remains_in_history(self):
        provider = MagicMock()
        provider.ask.return_value = {"error": "incomplete", "output_tokens": 4096}
        b = Proposals(provider, model_first=True, combine_two=True)
        result = b.ask("a", "b", examples("zigzag"))
        self.assertEqual(len(result["proposals"]), 2)
        self.assertEqual(b.history[0]["raw"], provider.ask.return_value)
        self.assertTrue(b.history[0]["network_slot"])
        self.assertEqual(b.history[0]["source"], "two_patterns")
        provider.ask.assert_called_once()

    def test_service_failure_does_not_block_delivery(self):
        provider = MagicMock()
        provider.ask.return_value = {"error": "timeout"}
        a = Agent()
        f = truth("sandwich", "1", 0)
        r = work(a, demo(), lambda kind, scope, item, x: f(x), provider=provider)["decision"]
        self.assertEqual(r["net_cost"], r["total"])
        self.assertEqual(r["requested"], 1)
        self.assertIsNone(r["tested"])
        self.assertEqual(r["study_stop"], "timeout")
        self.assertEqual(r["status"], "settled")

    def test_controlled_new_positions_need_independent_verification(self):
        provider = MagicMock()
        provider.ask.return_value = {"proposals": [["xor", 1, 2], ["xor", 3, 4]]}
        f = truth("two_ends", "0", 0)
        result = work(Agent(), demo(), lambda kind, scope, item, x: f(x), provider=provider)
        r = result["decision"]
        self.assertEqual(r["requested"], 1)
        self.assertEqual(r["study_cost"], 120)
        self.assertEqual(r["history"][2]["purpose"], "validate")
        self.assertFalse(r["retired"])
        self.assertGreater(r["delivery_spent"], 0)
        self.assertEqual(len(provider.ask.call_args.args[2]), 16)

    def test_pickle_free_cli_replay(self):
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            t = demo()
            save(root / "task", t)
            q = Agent().begin(t).decide()
            f = truth("echo", "0", 0)
            save(root / "first", [{"ticket": q["ticket"], "values": [f(x) for x in q["inputs"]]}])
            args = [
                "synthesis",
                str(root / "task"),
                "--receipts",
                str(root / "first"),
                "--propose-to",
                str(root / "second"),
                "--cognix",
                "--ledger",
                str(root / "ledger"),
            ]
            b = StringIO()
            with redirect_stdout(b), patch("sys.argv", args), patch(
                "discovery.online.connection", side_effect=AssertionError
            ):
                main()
            result = parse_json(b.getvalue())
            self.assertEqual(result["decision"]["purpose"], "validate")
            self.assertEqual(result["sources"][0]["source"], "projection")
            self.assertEqual(Agent().begin(t, load(root / "second")).result(), result["decision"])
            self.assertFalse((root / "ledger").exists())
