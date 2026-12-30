"""Offline tests. The clients and saved model are never needed for this suite."""

from __future__ import annotations

import json
import os
import unittest
from copy import deepcopy
from http.client import HTTPConnection, HTTPResponse
from pathlib import Path
from socket import create_connection
from tempfile import TemporaryDirectory
from unittest.mock import patch

from checks.field_audit import FIELD, charge_check, inspect_live, rebuild
from checks.field_controls import third_hypothesis
from checks.field_diagnosis import derive
from checks.field_page import START, calibration, render
from checks.field_replay import retain
from checks.field_stats import cost, paired
from checks.field_truth import (
    as_list,
    audit_repair,
    can_pay,
    change,
    keys,
    objection,
    plans,
    witness,
)
from checks.study_audit import numbering
from comparison.broker import Book, load, native_text, question
from comparison.domain import fixture, prompt, syntax
from comparison.episode import Trial, simple
from comparison.fixed import MODES, compare
from comparison.native import CLIENTS, prepare
from comparison.study import files, generate
from comparison.wire import encode, gateway
from copy_agent.files import Data, Refusal
from proposal_agent.bench import Pair

LIMITS = {"call_cap": 3, "usage_stop": 15}


class Cohort(unittest.TestCase):
    def test_frozen_work_and_denominators(self) -> None:
        sealed = load(FIELD / "sealed.json")
        self.assertEqual(files(), sealed["conditions"]["sources"])
        tasks = sealed["tasks"]
        self.assertEqual(generate(tasks["seed"]), tasks)
        cases = tasks["cases"]
        self.assertEqual(len(cases), 24)
        self.assertEqual(len(set(c["seal"] for c in cases)), 24)
        self.assertEqual(len(set(tasks["decisions"])), 40)
        self.assertEqual(len(tasks["decisions"]) * len(MODES), 280)
        for i, c in enumerate(cases):
            self.assertCountEqual(
                c["order"], ["simple", "plain", "checked"] + (list(CLIENTS) if i < 6 else [])
            )
        for i in range(0, 24, 3):
            self.assertCountEqual([c["family"] for c in cases[i : i + 3]], range(3))

    def test_public_card_has_two_worlds_and_one_usable_experiment(self) -> None:
        for family in range(3):
            for seed in (19, 72):
                task = fixture(seed, family)
                card = task.card
                original = deepcopy(card)
                valid = plans(card)
                self.assertCountEqual(valid, [as_list(w.before) for w in task.arms])
                self.assertEqual(len(valid), 2)
                self.assertEqual(set(card), {"shape", "edit", "rows", "seen"})
                self.assertNotIn(task.seal(), prompt(card))
                for name in ("seed", "target", "side", "batches"):
                    self.assertNotIn(name, prompt(card))
                proposed = simple(card)
                self.assertEqual(card, original)
                self.assertEqual(0, objection(card, proposed, valid))
                self.assertNotEqual(*(w.measure(proposed[2]) for w in task.arms))
                self.assertNotEqual(*(w.expected() for w in task.arms))
                for w in task.arms:
                    self.assertEqual(as_list(w.target), change(card, as_list(w.before)))

    def test_cost_certificates_need_a_feasible_first_step(self) -> None:
        for mode in MODES:
            row = compare(42, mode)
            can_pay(row)
            row["minimum"] += 1
            with self.assertRaises(AssertionError):
                can_pay(row)
        bad = compare(76, "locate_off")
        bad["agent"]["choice"] = 1
        with self.assertRaises(AssertionError):
            can_pay(bad)

    def test_paired_counts_limits_and_symmetry(self) -> None:
        tied = paired([True] * 24, [True] * 24)
        self.assertEqual((24, 1, 0), (tied["both"], tied["exact_two_sided_p"], tied["delta"]))
        self.assertGreater(tied["conservative95"][1], 0.15)
        left = [True] * 7 + [False]
        right = [True] + [False] * 7
        result = paired(left, right)
        self.assertEqual(
            [result[k] for k in ("both", "left_only", "right_only", "neither")], [1, 6, 0, 1]
        )
        self.assertEqual(result["exact_two_sided_p"], 0.03125)
        reverse = paired(right, left)
        self.assertEqual(reverse["delta"], -result["delta"])
        self.assertEqual(
            reverse["conservative95"], [-p for p in reversed(result["conservative95"])]
        )
        with self.assertRaises(AssertionError):
            paired([False], [])
        with self.assertRaises(AssertionError):
            paired([], [])

    def test_missing_receipts_not_treated_as_zero_usage(self) -> None:
        data = cost(
            [
                {"reply": {"error": "timeout"}, "wall_us": 240},
                {"reply": {"total_tokens": 31}, "wall_us": 44},
            ]
        )
        self.assertEqual(
            (data["requests"], data["missing"], data["tokens"], data["request_time_us"]),
            (2, 1, 31, 284),
        )


class Offline(unittest.TestCase):
    def setUp(self) -> None:
        temp = TemporaryDirectory(prefix="agent-control-")
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()

    def test_replay_keeps_a_fresh_controlled_directory_for_a_failure(self) -> None:
        task = fixture(49, 0)
        case = {
            "id": "x",
            "side": 1,
            "seed": 49,
            "family": 0,
            "seal": task.seal(),
            "order": ["checked"],
        }
        trial = Trial(self.folder / "x-checked", task, case, "checked")
        idea = simple(task.card)
        trial.last = {"kind": "probe", "value": idea}
        trial.tool({"plan": encode(idea)})
        trial.final = []
        row = trial.finish()
        self.assertEqual(row["status"], "invalid_1")
        where = self.folder / "runs"
        where.mkdir()
        new = where / "review"
        with (
            patch("checks.field_replay.ROOT", self.folder),
            patch("comparison.broker.send", side_effect=AssertionError),
        ):
            with self.assertRaises(Refusal):
                retain(self.folder / "elsewhere", case, row)
            report = retain(new, case, row)
            self.assertFalse(report["verified"])
            self.assertEqual(report["status"], "invalid_1")
            self.assertFalse(list((new / "copies").iterdir()))
            with self.assertRaises(Refusal):
                retain(new, case, row)
            self.assertEqual(load(new / "replay.json")["trial"], report["trial"])
            self.assertEqual(load(new / "replay.json")["recorded_probes"][0][0], encode(idea))
            with self.assertRaises(AssertionError):
                rebuild((case, {**row, "status": "invalid_5"}))

    def test_local_derivation_requires_exactly_one_matching_forecast(self) -> None:
        task = fixture(138, 2)
        plan = simple(task.card)
        exp = syntax(task.card, plan)
        for world in task.arms:
            actual = world.measure(exp.probe)
            self.assertEqual(
                derive(task.card, exp, actual),
                [witness(exp.forecasts[0], actual), as_list(world.before), as_list(world.target)],
            )
        self.assertIsNone(derive(task.card, exp, [9, 9]))
        plan[2] = task.card["rows"][:2]
        tied = syntax(task.card, plan)
        self.assertIsNone(derive(task.card, tied, tied.forecasts[0]))

    def test_third_hypothesis_remains_possible(self) -> None:
        data = third_hypothesis()
        self.assertEqual(data["aliased"][0], data["aliased"][2])
        self.assertNotEqual(data["aliased"][0], data["aliased"][1])
        self.assertEqual(len({tuple(x) for x in data["distinguished"]}), 3)
        self.assertEqual(data["revised"], [[1, 1, 3], [3], [4, 3]])

    def test_offline_display_and_calibration(self) -> None:
        payload = {"sample": "</script><aside>&"}
        template = START + "{}" + "</script>"
        source = render(template, payload)
        self.assertEqual(source.count("</script>"), 1)
        self.assertEqual(json.loads(source.split(START)[1].split("</script>")[0]), payload)
        self.assertEqual(source, render(source, payload))
        self.assertEqual(
            calibration(), {"requests": 16, "input": 34299, "output": 25664, "tokens": 59963}
        )

    def test_unchanged_prefix_shares_one_bill_only(self) -> None:
        q = question("card", [], "", True)
        with patch(
            "comparison.broker.send", return_value={"error": "length", "total_tokens": 10}
        ) as model:
            book = Book(self.folder, "dummy", LIMITS, 3)
            event = book.ask("example/paired", 1, q)
            again = Book(self.folder, "dummy", LIMITS, 3)
            self.assertEqual({**event, "reuse": True}, again.ask("example/paired", 1, q))
            self.assertEqual(again.sent, 0)
            different = again.ask("example/paired", 2, question("card", [], "", False))
            self.assertFalse(different["reuse"])
            with self.assertRaises(Refusal):
                again.ask("other/paired", 1, q)
            self.assertEqual(model.call_count, 2)

    def test_unresolved_request_blocks_any_retry(self) -> None:
        q = question("card", [], "", True)
        with patch("comparison.broker.send", side_effect=OSError) as model:
            book = Book(self.folder, "dummy", LIMITS, 2)
            with self.assertRaises(OSError):
                book.ask("example/paired", 1, q)
            with self.assertRaises(Refusal):
                book.ask("example/paired", 1, q)
            with self.assertRaises(Refusal):
                Book(self.folder, "dummy", LIMITS, 2)
            model.assert_called_once()

    def test_client_receives_only_temporary_credentials_and_home(self) -> None:
        private = "private-model-settings"
        with (
            patch.dict(
                os.environ,
                {"DEEPSEEK_API_KEY": private, "OPENAI_API_KEY": private, "USERPROFILE": private},
            ),
            patch("comparison.native.binaries", return_value=[self.folder / "fixture.exe"]),
        ):
            for client in CLIENTS:
                tmp = self.folder / client
                tmp.mkdir()
                cmd, env, work = prepare(client, "card", tmp, 35789, "local")
                self.assertNotIn(private, encode([cmd, env]))
                self.assertEqual(work, tmp / "task")
                self.assertEqual(list(work.iterdir()), [])
                self.assertEqual(Path(env["USERPROFILE"]), tmp / "home")
                self.assertNotIn(private, native_text({"system": private, "input": [private]}))
                self.assertEqual(
                    native_text(
                        {
                            "messages": [
                                {"role": "user", "content": "discard"},
                                {"role": "system", "content": "keep"},
                            ]
                        }
                    ),
                    "keep",
                )
                with self.assertRaises(Refusal):
                    native_text({"instructions": "connect to 127.0.0.1:35789"})

    def test_gateway_requires_key_and_unambiguous_tool(self) -> None:
        calls = []

        def handler(tag: str, body: Data) -> Data:
            calls.append(tag)
            return {"text": "[]"}

        tool = {"name": "mcp__bench__probe"}
        with gateway(handler) as (port, key):

            def submit(route: str, payload: Data) -> tuple[int, bytes]:
                # This fixture deliberately rejects a bad route before reading
                # the body. A separate late send can reset the loopback socket
                # on Windows before the test sees the server's 403 response.
                body = encode(payload).encode()
                head = (
                    f"POST {route} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                    f"Accept-Encoding: identity\r\nContent-Length: {len(body)}\r\n\r\n"
                ).encode("ascii")
                with create_connection(("127.0.0.1", port), timeout=5) as stream:
                    stream.sendall(head + body)
                    with HTTPResponse(stream) as res:
                        res.begin()
                        return res.status, res.read()

            self.assertEqual(submit("/wrong/measure", {})[0], 403)
            self.assertEqual(submit(f"/{key}/responses", {"tools": [tool, tool]})[0], 400)
            self.assertEqual(calls, [])
            for endpoint in ("responses", "chat/completions", "messages"):
                status, data = submit(f"/{key}/v1/{endpoint}", {"tools": [tool], "model": "sample"})
                self.assertEqual(status, 200)
                self.assertIn(b"[]", data)
        self.assertEqual(calls, ["model"] * 3)

    def test_proposal_and_measurement_cannot_be_substituted(self) -> None:
        task = fixture(13, 2)
        t = Trial(self.folder / "case", task, {"id": "example", "side": 0}, "checked")
        good = simple(task.card)
        t.last = {"kind": "probe", "value": good}
        with self.assertRaises(Refusal):
            t.tool({"plan": "[]"})
        self.assertEqual(t.attempts, 0)
        receipt = t.tool({"plan": encode(good)})
        self.assertIn("actual", receipt)
        with self.assertRaises(Refusal):
            t.receive(good)
        self.assertEqual(load(t.folder / "evidence" / "debit.json")["cost"], 1)

    def test_invalid_probe_spends_plain_read_and_checked_can_amend(self) -> None:
        task = fixture(61, 1)
        valid = simple(task.card)
        first, second, _, patch_a = valid
        equal = [first, second, task.card["rows"][:2], patch_a]

        def counter_world(pair: Pair) -> int:
            return next(i for i, w in enumerate(pair.arms) if as_list(w.before) != first)

        side = counter_world(task)
        world = task.arms[side]
        case = {
            "id": "x",
            "side": side,
            "seed": 61,
            "family": 1,
            "seal": task.seal(),
            "order": ["plain", "checked"],
        }
        old = as_list(world.before)
        repair = as_list(world.target)
        table = valid[2]
        delta = witness(numbering(table, keys(first, 1)), world.measure(table))
        self.assertNotEqual(delta[0], 0)
        good_final = [delta, old, repair]
        with patch(
            "comparison.broker.send",
            side_effect=[
                {"kind": "probe", "value": equal},
                {"kind": "final", "value": [[0, 0, 0], old, repair]},
                {"kind": "probe", "value": valid},
                {"kind": "final", "value": good_final},
            ],
        ) as send:
            book = Book(self.folder, "dummy", {"call_cap": 4, "usage_stop": 100}, 4)
            ledger: dict[str, Data] = {}
            for arm in ("plain", "checked"):
                t = Trial(self.folder / ("x-" + arm), task, case, arm)
                t.direct(book)
                row = json.loads(encode(t.finish()))
                row["fixture_us"] = 1
                inspect_live(case, self.folder, row)
                charge_check(case, row, ledger, None, None)
                audit_repair(case, row, row["plan"])
                self.assertEqual(row["readings"], 1)
                if arm == "plain":
                    self.assertEqual(row["status"], "invalid_3")
                    self.assertFalse(row["verified"])
                    self.assertFalse(any((t.folder / "copies").iterdir()))
                else:
                    self.assertTrue(row["verified"])
                    self.assertEqual(row["reasons"], [3])
                    self.assertEqual(row["final"], good_final)
                    self.assertTrue(rebuild((case, row)))
                    for field, bad in (
                        ("readings", 2),
                        ("witness", [0, 0, 0]),
                        ("final", [delta, old, patch_a]),
                    ):
                        altered = {**row, field: bad}
                        with self.assertRaises(AssertionError):
                            audit_repair(case, altered, row["plan"])
                    with self.assertRaises(AssertionError):
                        audit_repair({**case, "side": 1 - side}, row, row["plan"])
                    fraud = deepcopy(row)
                    fraud["calls"][0]["question"] = "0" * 64
                    with self.assertRaises(AssertionError):
                        charge_check(case, fraud, {}, None, None)
            self.assertEqual(send.call_count, 4)
            self.assertEqual(len(ledger), 4)

    def test_declined_ideas_do_not_touch_the_exporter(self) -> None:
        task = fixture(91, 0)
        a, b, probe, fix = simple(task.card)
        bad = [
            ([a, a, probe, fix], 2),
            ([a, b, probe, change(task.card, b)], 4),
            ([a, b, [probe[0], probe[0]], fix], 3),
            ([a, b, [], fix], 1),
        ]
        for n, (idea, why) in enumerate(bad):
            t = Trial(self.folder / f"case{n}", task, {"id": "x", "side": 0}, "checked")
            with patch.object(type(t.world), "measure", side_effect=AssertionError):
                self.assertEqual(t.receive(idea)["reason"], why)
                self.assertFalse(any((t.folder / "evidence").iterdir()))
                self.assertFalse(t.finish()["verified"])

    def test_client_output_is_compared_to_the_last_reply(self) -> None:
        task = fixture(29, 0)
        trial = Trial(self.folder / "case", task, {"id": "x", "side": 0}, "codex")

        def client(
            arm: str, card: str, port: int, key: str, timeout: int, debug: bool
        ) -> tuple[int, str]:
            self.assertEqual(arm, "codex")
            conn = HTTPConnection("127.0.0.1", port, timeout=5)
            try:
                body = {
                    "model": "fixture",
                    "tools": [{"name": "mcp__bench__probe"}],
                    "instructions": "system",
                    "input": [card],
                }
                conn.request("POST", f"/{key}/v1/responses", encode(body).encode())
                res = conn.getresponse()
                self.assertEqual(res.status, 200)
                self.assertIn(b"[1,2]", res.read())
            finally:
                conn.close()
            return 0, "[2,1]"

        with (
            patch("comparison.episode.run", side_effect=client),
            patch("comparison.broker.send", return_value={"kind": "final", "value": [1, 2]}),
        ):
            trial.native(Book(self.folder, "dummy", LIMITS, 1))
        self.assertIsNone(trial.final)
        self.assertEqual(trial.finish()["status"], "transcript")

    def test_reused_model_time_is_included_in_the_cap(self) -> None:
        task = fixture(43, 2)
        t = Trial(self.folder / "case", task, {"id": "y", "side": 1}, "checked")
        t.deterministic()
        t.calls = [{"reuse": True, "wall_us": 311_000_000}]
        result = t.finish()
        self.assertEqual(result["status"], "timeout")
        self.assertFalse(result["verified"])
        self.assertFalse(any((t.folder / "copies").iterdir()))

    def test_failure_must_match_the_debit(self) -> None:
        task = fixture(52, 2)
        case = {
            "id": "x",
            "side": 0,
            "seed": 52,
            "family": 2,
            "seal": task.seal(),
            "order": ["plain"],
        }
        t = Trial(self.folder / "x-plain", task, case, "plain")
        with patch(
            "comparison.broker.send",
            return_value={
                "error": "length",
                "input_tokens": 4,
                "output_tokens": 8,
                "total_tokens": 12,
            },
        ):
            t.direct(Book(self.folder, "dummy", LIMITS, 1))
        row: Data = {**t.finish(), "fixture_us": 1, "plan": None}
        charge_check(case, row, {}, None, None)
        audit_repair(case, row, None)
        for k, v in (("status", "client"), ("final", []), ("verified", True)):
            with self.assertRaises(AssertionError):
                charge_check(case, {**row, k: v}, {}, None, None)
        bad = deepcopy(row)
        bad["calls"][0]["reply"]["total_tokens"] = 1
        with self.assertRaises(AssertionError):
            charge_check(case, bad, {}, None, None)
        seen: dict[str, Data] = {}
        charge_check(case, row, seen, None, None)
        with self.assertRaises(AssertionError):
            charge_check(case, row, seen, None, None)


if __name__ == "__main__":
    unittest.main()
