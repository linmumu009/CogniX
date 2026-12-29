"""Regression controls for learning a reason to doubt from a verified failure."""

from copy import deepcopy
from itertools import product
from pathlib import Path
from random import Random
from typing import Any
from unittest import TestCase
from unittest.mock import MagicMock, patch

from checks.discovery.worlds import project
from checks.relations.cases import truth
from checks.short_tables.recurrent import expose, pressure
from checks.discovery.suspicion import scaled
from checks.discovery.oracle import checked
from concepts.task import Task
from discovery.agent import Agent as Baseline
from discovery.features import Rule, load_expr, value
from discovery.record import Data, digest
from reflection import Agent, work
from reflection.errors import Concern, LearnedAudit, induce
from reflection.work import LocalFirst
from short_table import suggest
from tests.test_relations import samples


def label(x: str) -> int:
    return int(x[0] == x[-1])


def shift(x: str) -> int:
    return int(x[3] != x[-4])


def blind(manifest: Data, price: int = 48) -> Data:
    return {
        "work": scaled(manifest, price),
        "study": {"budget": 0, "price": 8, "calls": 0, "widths": []},
    }


class SmallTables(TestCase):
    def test_unseen_or_incomplete_rows_stop(self):
        for rows in (
            samples(label, 4, 4)[:-1],
            samples(label, 4, 5),
            samples(label, 5, 5),
            samples(lambda x: 0, 3, 3),
        ):
            self.assertEqual(suggest(rows), [])
        with self.assertRaises(ValueError):
            suggest([["00", 1], ["00", 0]])

    def test_first_four_tables_missed_by_cofactor_search(self):
        for mask in (16104, 24296, 26753, 27581):
            examples: list[list[Any]] = [[format(i, "04b"), (mask >> i) & 1] for i in range(16)]
            p = suggest(examples)
            self.assertEqual(p, suggest(examples[::-1]))
            self.assertEqual(len(p), 2)
            for raw in p:
                self.assertEqual(len({value(load_expr(raw), x) ^ y for x, y in examples}), 1)

    def test_authorized_but_unneeded_model_does_not_even_read_profile(self):
        agent = Agent()
        f = truth("exception", 1)
        b = project(Random(199), "one", funded=True, count=8)
        with patch("discovery.online.connection", side_effect=AssertionError):
            row = work(agent, b, lambda k, s, i, x: f(x), ledger=Path("must-never-be-used"))
        self.assertEqual(row["sources"][0]["source"], "local_table")
        self.assertEqual(row["decision"]["requested"], 0)
        self.assertEqual(row["decision"]["net_cost"], row["decision"]["total"] - 8)
        self.assertTrue(row["decision"]["tested"])

    def test_a_missing_representation_can_still_be_delegated(self):
        def f(x: str) -> int:
            return int((x[0] == x[1] == x[2]) != ("11" in x))

        broker = MagicMock()
        broker.ask.return_value = {
            "proposals": [
                ["and", ["not", ["xor", 1, 2]], ["not", ["xor", 2, 3]]],
                ["any", ["and", "i1", "i2"]],
            ]
        }
        b = project(Random(199), "unseen", funded=True, count=12)
        r = work(Agent(), b, lambda k, s, i, x: f(x), provider=broker)
        self.assertIsNotNone(r["decision"]["tested"])
        self.assertEqual(r["decision"]["requested"], 1)
        self.assertEqual(r["decision"]["net_cost"], r["decision"]["total"])
        broker.ask.assert_called_once()
        self.assertEqual(broker.ask.call_args.args[2], samples(f))

    def test_checked_end_projection_with_no_sliding_explanation(self):
        def f(x: str) -> int:
            return int(x[0] == "1" and (x[1] + x[-2:]).count("1") >= 2)

        broker = MagicMock()
        source = LocalFirst(broker)
        result = source.ask("task", "request", samples(f))
        self.assertTrue(result["proposals"])
        self.assertEqual(source.history[0]["source"], "local_projection")
        broker.ask.assert_not_called()
        self.assertTrue(
            any(
                len({value(load_expr(e), x) ^ y for x, y in samples(f, 6, 9)}) == 1
                for e in result["proposals"]
            )
        )


class History(TestCase):
    old: Baseline
    adaptive: Agent
    proof: Data
    manifest: Data

    @classmethod
    def setUpClass(cls) -> None:
        initial = Baseline()
        checked(initial, project(Random(712), "measured", funded=True, count=16), label)
        cls.old, cls.adaptive, cls.proof = expose(initial, 411, "measured", label, shift)
        cls.manifest = pressure(Random(811), "measured", label, shift)

    def test_a_new_expression_can_have_the_same_meaning(self):
        self.assertNotEqual(self.proof["before"], self.proof["after"])
        self.assertEqual(self.old.version, self.adaptive.version)
        self.assertEqual(len(self.adaptive.concerns()), 1)
        self.assertEqual(self.adaptive.concerns()[0]["residual"]["features"], [["xor", -4, 4]])
        b = blind(self.manifest)

        def shifted(x: str) -> int:
            return label(x) ^ shift(x)

        source = deepcopy(self.adaptive)
        fixed = checked(deepcopy(self.old), b, shifted)
        revised = checked(source, b, shifted)
        self.assertEqual(fixed["delivery"], revised["delivery"])
        self.assertEqual(fixed["risk"]["hazard"], revised["risk"]["hazard"])
        self.assertEqual(fixed["probes"], [])
        self.assertEqual(revised["audit"]["status"], "withdrawn")
        self.assertLess(revised["total"], fixed["total"])
        self.assertEqual(Agent.load(source.export()).concerns(), source.concerns())
        self.assertEqual(
            Agent.resume_original(self.old.export()).concerns(), self.adaptive.concerns()
        )

    def test_equivalent_local_forecast_does_not_imply_global_equivalence(self):
        b = self.manifest
        t = Task.read(b["present"])
        q = [Task.read(job) for job in b["queue"]]
        c = self.adaptive.concerns()[0]
        good = Rule((1, -1), (1, 0, 0, 1))
        other = Rule((1, -1), (1, 0, 0, 1))
        compatible = Concern(t.criterion, good, Rule((4, -4), (0, 1, 1, 0)), c["source"], 16, 8, 12)
        menu = tuple(range(len(t.words)))
        # All present verdicts are true, but many in the future are false.
        self.assertEqual(set(map(other.predict, t.words)), {1})
        similar = Rule((1,), (0, 1) if t.words[0][0] == "1" else (1, 0))
        self.assertTrue(all(similar.predict(x) == good.predict(x) for x in t.words))
        self.assertTrue(any(similar.predict(x) != good.predict(x) for j in q for x in j.words))
        self.assertFalse(LearnedAudit(similar, t, q, menu, (1, 3), (compatible,)).prior_sources)
        foreign = Concern("other", good, compatible.residual, c["source"], 16, 8, 12)
        self.assertFalse(LearnedAudit(other, t, q, menu, (1, 3), (foreign,)).prior_sources)

    def test_cheap_or_unlicensed_or_no_opportunity(self):
        for key in ("cheap", "rights", "funds", "queue"):
            b = blind(self.manifest, 1 if key == "cheap" else 48)
            if key == "rights":
                b["work"]["audit"] = []
            if key == "funds":
                b["work"]["budget"] = 0
            if key == "queue":
                b["work"]["queue"] = []
            out = checked(deepcopy(self.adaptive), b, label)
            self.assertFalse(out["probes"], key)
            self.assertFalse(out["retired"])

    def test_stale_invalidation_and_false_history(self):
        a = deepcopy(self.adaptive)
        saved = a.export()
        s = a.begin(blind(self.manifest))
        a.invalidate(saved["events"][0]["brief"]["work"]["present"]["scope"])
        self.assertEqual(a.concerns(), [])
        self.assertEqual(Agent.load(a.export()).concerns(), [])
        with self.assertRaises(ValueError):
            s.decide()
        saved["events"][-1]["receipts"][0]["ticket"] = digest("other")
        with self.assertRaises(ValueError):
            Agent.load(saved)

    def test_unfit_explanations_are_rejected(self):
        observations = [
            (x, shift(x)) for n in (8, 9, 10) for x in map("".join, product("01", repeat=n))
        ]
        r = induce(observations)
        self.assertIsNotNone(r)
        self.assertEqual(r, induce(reversed(observations)))
        self.assertIsNone(induce([*observations, ("00000000", 1)]))
        self.assertIsNone(induce(observations[:320]))
        revised = observations[:-1] + [(observations[-1][0], 1 - observations[-1][1])]
        self.assertIsNone(induce(revised))
        self.assertIsNone(induce([(x, 0) for x, y in observations]))
