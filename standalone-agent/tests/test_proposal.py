"""No provider required. Hidden fixture access is confined to these test doubles."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import replace
from itertools import permutations
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any
from unittest import TestCase
from unittest.mock import patch

from copy_agent.engine import invalidate, run
from copy_agent.files import Data, Refusal, record, stamp
from decision_agent import cognix
from proposal_agent.bench import Pair, pair, tables
from proposal_agent.experiment import checked_tree, expand, known_count
from proposal_agent.ledger import Ledger, Pause, answer_ok
from proposal_agent.pipeline import (
    Layout,
    Material,
    Predicate,
    complete,
    conflict,
    first,
    inspect,
    need,
    switches,
)
from proposal_agent.rules import (
    Rejected,
    Rule,
    consistent,
    contradiction,
    examine,
    exclusions,
    relationships,
    revise,
)
from proposal_agent.sensors import layout_for, material
from proposal_agent.study import contract, execute, start

INFO = {"provider": "synthetic", "model": "fake", "protocol": "test"}
ROUTE = {**INFO, "route": "f" * 64}


def scripted(p: Pair) -> list[list[Any]]:
    """Private test double only. Produce two valid, distinguishable hypotheses."""
    a, b = p.arms
    probe = next(
        rows for rows in tables(len(p.card["rows"][0])) if a.measure(rows) != b.measure(rows)
    )
    first = a.measure(probe)
    return [
        [Rule(*a.before).describe(), Rule(*b.before).describe(), probe, Rule(*a.target).describe()],
        [[0, 0, 0], Rule(*a.before).describe(), Rule(*a.target).describe()],
        [
            contradiction(first, b.measure(probe)),
            Rule(*b.before).describe(),
            Rule(*b.target).describe(),
        ],
    ]


def compact(idea: list[Any]) -> list[Any]:
    a, b, rows, fix = idea
    return [a[0] + a[1], b[0] + b[1], rows, fix[0] + fix[1]]


def reply(value: list[Any]) -> Data:
    return {**INFO, "tokens": 11, "proposal": value}


class Premises(TestCase):
    def test_frozen_pairs_identical_observable_data_opposite_conclusion(self) -> None:
        for kind in range(1, 5):
            for seed in (2, 20, 200, 2222):
                p = pair(seed, kind)
                left, right = p.arms
                self.assertEqual(p.seal(), pair(seed, kind).seal())
                self.assertNotEqual(left.expected(), right.expected())
                self.assertEqual(left.measure(p.card["rows"]), right.measure(p.card["rows"]))
                self.assertEqual({Rule(*w.before) for w in p.arms}, set(consistent(p.card)))
                initial, keep, change = scripted(p)
                self.assertEqual(expand(p.card, compact(initial)), initial)
                with self.assertRaises(Rejected):
                    expand(p.card, [*compact(initial)[:3], []])
                plan = examine(p.card, initial)
                for w, response in ((left, keep), (right, change)):
                    act = w.measure(plan.probe)
                    belief, repair = revise(p.card, plan, act, response)
                    self.assertEqual(belief, Rule(*w.before))
                    self.assertEqual(checked_tree(w, repair)[0], w.expected())
                    with self.assertRaises(Rejected):
                        revise(p.card, plan, act, change if w is left else keep)
                with self.assertRaises(Refusal):
                    checked_tree(right, plan.tentative)

    def test_inputs_are_empirical_and_only_falsified_premises_are_removed(self) -> None:
        for kind in range(1, 5):
            p = pair(39, kind)
            self.assertTrue(relationships(p.card))
            for code, col, *_ in exclusions(p.card):
                for candidate in consistent(p.card):
                    self.assertNotIn(col, candidate.groups if code == 1 else candidate.order[:1])

    def test_predicted_agreement_does_not_buy_an_experiment(self) -> None:
        p = pair(3, 1)
        raw = scripted(p)[0]
        raw[2] = p.card["rows"][:3]
        with self.assertRaises(Rejected) as error:
            examine(p.card, raw)
        self.assertEqual(error.exception.reason[0], 3)
        # There are additional hypotheses unmentioned by the provider.
        card = {
            "shape": [0, 1],
            "edit": [4, 4],
            "rows": [[0, 0, 0, 0], [1, 1, 1, 1]],
            "seen": [1, 2],
        }
        with self.assertRaises(Rejected) as error:
            examine(card, [[[], [1]], [[], [2]], [[0, 1, 0, 0], [1, 0, 1, 0]], [[4], [1]]])
        self.assertEqual(error.exception.reason[0], 3)

    def test_receipt_witness_and_repair_cannot_be_chosen_independently(self) -> None:
        p = pair(104729, 1)
        initial, keep, change = scripted(p)
        exp = examine(p.card, initial)
        actual = p.arms[1].measure(exp.probe)
        for pos in range(3):
            dishonest = deepcopy(change)
            dishonest[pos] = keep[pos]
            with self.assertRaises(Rejected):
                revise(p.card, exp, actual, dishonest)
        with self.assertRaises(Rejected):
            revise(p.card, exp, [99, 99], change)
        with self.assertRaises(Rejected):
            examine(p.card, [*initial[:3], initial[0]])

    def test_unsupported_requests_and_unknown_data_are_inert(self) -> None:
        p = pair(31, 4)
        raw = scripted(p)[0]
        for value in ([True], [[0, "path"]], {"approve": True}, [0.0], [-1234], [[[[[[[1]]]]]]]):
            self.assertFalse(answer_ok("discover", value))
        for value in [raw + [{"skip": "verify"}], {"run": 1}, [raw[0], raw[1], [[1]] * 6, raw[-1]]]:
            with self.assertRaises(Rejected):
                examine(p.card, value)
        for column in (True, 0, -4, 6, 2.0, "1"):
            with self.assertRaises(Rejected):
                Rule.parse([[], [column]], p.card, old=True)
        self.assertFalse(answer_ok("analogy", ["http://elsewhere", "文字"]))


class MaterialTests(TestCase):
    def test_first_spend_moves_and_impossible_readings_stop(self) -> None:
        for seed in range(8):
            rows = switches(seed)
            self.assertEqual(
                [r["tag"] for r in rows], ["after-1", "after-2", None, "proposed", None, "prepare"]
            )
            self.assertEqual([r["minimum"] for r in rows], [4, 4, 5, 4, 5, 3])
            self.assertEqual(need(Layout(seed, 3, 2, 1)), [[1, 2], [2, 3]])
        self.assertNotEqual(switches(2)[0]["action"], switches(3)[0]["action"])

    def test_all_candidate_readings_repriced_and_rechecked_after_changes(self) -> None:
        for count in (3, 4, 5):
            layout = layout_for(682, count)
            blockers = need(layout)
            old = None
            for version in (0, 1):
                rows = material(layout, version)
                if old:
                    self.assertTrue(conflict(rows, old.rule, blockers))
                    self.assertEqual(
                        first(layout, replace(old, rows=rows))["status"], "over_budget"
                    )
                passing = []
                for op in (1, 2, 3):
                    for x, y in permutations(range(1, len(rows[0][0]) + 1), 2):
                        pred = Predicate(op, x, y)
                        if conflict(rows, pred, blockers):
                            with self.assertRaises(Rejected):
                                inspect(layout, rows, blockers, pred.describe())
                        else:
                            passing.append(inspect(layout, rows, blockers, pred.describe()))
                self.assertTrue(passing)
                old = passing[0]
                self.assertEqual(complete(layout, old)["worst"], layout.budget)
                for bad in (
                    replace(old, price=old.price + 1),
                    replace(old, trusted=False),
                    replace(old, allowed=False),
                ):
                    self.assertIsNone(first(layout, bad)["action"])

    def test_labels_singleton_collisions_and_unknown_programs(self) -> None:
        data = Material([[[1, 1]], [[1, 1]], [[2, 1]]], Predicate(1, 1, 2))
        self.assertIsNone(first(Layout(3, 3, 2, 1), data)["action"])
        for value in ([0, 1, 2], [True, 1, 2], [2, 0, 1], [3, 3, 3], [4, 2, 1], [2, 3, 1, 1]):
            with self.assertRaises(Rejected):
                Predicate.parse(value, 4)


class RealExecution(TestCase):
    def setUp(self) -> None:
        tmp = TemporaryDirectory(prefix="proposals-")
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name).resolve()
        self.location = self.tmp / "actual"
        self.seed = 123
        self.manifest = start(self.location, "pilot", self.seed)
        self.p = pair(self.seed, 1)
        self.script = scripted(self.p)
        route = patch.object(cognix, "study_connection", return_value=ROUTE)
        route.start()
        self.addCleanup(route.stop)

    def test_no_requests_without_explicit_authorization(self) -> None:
        with patch.object(cognix, "study_proposal", side_effect=AssertionError):
            self.assertEqual(execute(self.location)["reason"], "request_limit")
            self.assertEqual(execute(self.location, live=True, allowance=0)["sent_now"], 0)
        self.assertEqual(list((self.location / "requests").iterdir()), [])

    def test_repeated_and_weak_proposals_cannot_write(self) -> None:
        invalid = deepcopy(self.script[0])
        invalid[-1] = self.script[2][-1]  # applies the other world's repair
        with patch.object(
            cognix, "study_proposal", side_effect=[reply(compact(invalid)), reply(invalid)]
        ) as ask:
            result = execute(self.location, live=True, allowance=6)
            self.assertEqual(result["status"], "incomplete")
            self.assertEqual(result["pairs"][0]["status"], "repeated")
            self.assertEqual(ask.call_count, 2)
            self.assertEqual(execute(self.location)["sent_now"], 0)
            self.assertEqual(list((self.location / "copies").iterdir()), [])
            self.assertFalse(any((self.location / "evidence").glob("*-reading.json")))

    def test_disagreement_replaces_only_the_probe(self) -> None:
        original = deepcopy(self.script[0])
        original[2] = self.p.card["rows"][:3]
        with patch.object(
            cognix,
            "study_proposal",
            side_effect=[reply(compact(original)), reply(self.script[0][2])],
        ) as ask:
            result = execute(self.location, live=True, allowance=2)
            self.assertEqual(result["status"], "paused")
            self.assertEqual(ask.call_args.args[1], "probe")
            self.assertEqual(ask.call_args.args[2]["first"], original[0])
            self.assertEqual(len(list((self.location / "evidence").glob("*-reading.json"))), 1)

    def test_an_ambiguous_transport_is_not_reissued(self) -> None:
        class Halt(Exception):
            pass

        with patch.object(cognix, "study_proposal", side_effect=Halt()) as ask:
            with self.assertRaises(Halt):
                execute(self.location, live=True, allowance=5)
            self.assertEqual(
                execute(self.location, live=True, allowance=5)["reason"], "unresolved_request"
            )
            self.assertEqual(ask.call_count, 1)

    def test_disappearing_reading_is_not_remeasured_for_free(self) -> None:
        with patch.object(
            cognix, "study_proposal", return_value=reply(compact(self.script[0]))
        ) as ask:
            execute(self.location, live=True, allowance=1)
            note = self.location / "evidence/export-1-a-reading.json"
            note.rename(self.tmp / "removed.json")
            lost = execute(self.location, live=True, allowance=3)
            self.assertEqual(lost["reason"], "unresolved_experiment")
            self.assertEqual(ask.call_count, 1)
            self.assertFalse(note.exists())

    def test_invalid_reply_is_counted_and_never_dispatched(self) -> None:
        with patch.object(
            cognix, "study_proposal", return_value={"status": "error", "code": "reply"}
        ) as ask:
            result = execute(self.location, live=True, allowance=4)
            self.assertEqual(
                (result["status"], result["calls"], result["usage_missing"]), ("incomplete", 1, 1)
            )
            self.assertEqual(ask.call_count, 1)
            self.assertEqual(list((self.location / "copies").iterdir()), [])

    def test_format_fault_can_only_switch_encoding_within_budget(self) -> None:
        broken = {"status": "error", "code": "reply", "format": 2, "tokens": 8}
        with patch.object(
            cognix, "study_proposal", side_effect=[broken, reply(self.script[0])]
        ) as ask:
            result = execute(self.location, live=True, allowance=2)
            self.assertEqual(
                (result["status"], result["tokens"], result["sent_now"]), ("paused", 19, 2)
            )
            first, second = (row.args[2] for row in ask.call_args_list)
            self.assertIn("compact", first)
            self.assertNotIn("compact", second)
            self.assertEqual(second["rejection"], [7, 2])
            self.assertEqual(second["rows"], first["rows"])
            self.assertEqual(second["edit"], first["edit"])
            self.assertEqual(len(list((self.location / "evidence").glob("*-experiment.json"))), 1)

    def test_explicit_provider_failure_stops_with_no_fallback(self) -> None:
        with patch.object(
            cognix, "study_proposal", return_value={"status": "error", "code": "timeout"}
        ) as ask:
            for _ in range(2):
                self.assertEqual(
                    execute(self.location, live=True, allowance=4)["reason"], "provider_failure"
                )
            self.assertEqual(ask.call_count, 1)

    def test_different_arms_cannot_borrow_each_others_answers(self) -> None:
        a = Ledger(self.location, contract("pilot", self.seed), live=True, allowance=1)
        with patch.object(cognix, "study_proposal", return_value=reply(self.script[0])):
            a.ask("a", "discover", self.p.card)
            b = Ledger(self.location, contract("pilot", self.seed), live=True, allowance=1)
            with self.assertRaises(Refusal):
                b.ask("b", "discover", self.p.card)
            with self.assertRaises(Refusal):
                b.ask("a", "discover", {"rows": ["do not forward"]})
            with self.assertRaises(Pause):
                a.ask("b", "discover", self.p.card)
            with self.assertRaises(Refusal):
                Ledger(self.location, contract("pilot", 1), replay=a.tape())

    def test_live_permissions_expiry_and_restart(self) -> None:
        initial, keep, change = self.script
        replies = [reply(compact(initial)), reply(keep), reply(change)]
        with patch.object(cognix, "study_proposal", side_effect=replies) as ask:
            first_run = execute(self.location, live=True, allowance=2)
            self.assertEqual(first_run["status"], "paused")
            self.assertEqual(first_run["sent_now"], 2)
            work = self.location / "copies/export-1-a/review"
            a = run(work, steps=0)
            self.assertTrue(a["delivered"])
            new = execute(self.location, live=True, allowance=1)
            self.assertEqual((new["status"], new["tokens"], new["sent_now"]), ("passed", 33, 1))
            self.assertEqual(run(work, steps=0), a)
            self.assertEqual(execute(self.location)["sent_now"], 0)
            self.assertEqual(ask.call_count, 3)
            self.assertEqual(
                set(ask.call_args_list[0].args[2]),
                {"rows", "shape", "seen", "edit", "identical", "compact"},
            )
            for call in ask.call_args_list[1:]:
                sent = call.args[2]
                self.assertTrue("actual" in sent and "forecasts" in sent)
                self.assertFalse(
                    {"target", "solution", "remaining", "witness", "expected"} & set(sent)
                )
            arms = new["pairs"][0]["arms"]
            self.assertEqual([x["refuted"] for x in arms], [False, True])
            self.assertNotEqual(arms[0]["copy"]["digest"], arms[1]["copy"]["digest"])
            for arm in arms:
                self.assertEqual(
                    (arm["copy"]["applications"], arm["copy"]["delivery_count"]), (1, 1)
                )
            fingerprint = arms[0]["copy"]["digest"]
            self.assertEqual(known_count(work, fingerprint)["status"], "verified")
            self.assertEqual(known_count(work, "unrelated")["status"], "unknown")
            invalidate(work, "verify")
            self.assertEqual(known_count(work, fingerprint)["status"], "unknown")
            with self.assertRaises(Refusal):
                execute(self.location, live=True, allowance=6)
            self.assertEqual(ask.call_count, 3)
            self.assertFalse(run(work, steps=0)["delivered"])

    def test_record_corruption_is_not_another_turn(self) -> None:
        with patch.object(
            cognix, "study_proposal", return_value=reply(compact(self.script[0]))
        ) as ask:
            execute(self.location, live=True, allowance=1)
            path = self.location / "answers/001.json"
            envelope = record(self.location, path)
            self.assertIn("result", envelope)
            path.write_text('{"checksum":"wrong","data":{}}', encoding="utf-8")
            with self.assertRaises(Refusal):
                execute(self.location, live=True, allowance=1)
            self.assertEqual(ask.call_count, 1)

    def test_known_evidence_does_not_let_tape_change_the_goal(self) -> None:
        spec = contract("pilot", self.seed)
        copy = deepcopy(spec)
        copy["limit"] = 200
        with self.assertRaises(Refusal):
            Ledger(
                self.location, spec, replay={"manifest": copy, "scope": stamp(copy), "calls": []}
            )
