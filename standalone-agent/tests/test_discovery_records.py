"""Record integrity, explicit consent, recovery of debits and offline CLI checks."""

from __future__ import annotations

from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from subprocess import CompletedProcess, TimeoutExpired
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from checks.discovery.performance import Tape
from decision_agent.model import parse_json
from discovery.agent import Agent
from discovery.__main__ import main
from discovery.online import Ledger, send
from discovery.operate import operate
from discovery.record import Data, encode, load, save
from .test_discovery import ADJ, both
from .test_discovery_agent import job

ROUTE = "a" * 64
ROWS = [["10", 0], ["11", 1]]


class RecordsTests(TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.ledger = self.root / "ledger"

    def client(self, limit=1):
        return Ledger(self.ledger, ROUTE, "authorized", 2, limit)

    def test_unresolved_debit_does_not_retry(self):
        with patch("discovery.online.send", side_effect=TimeoutError()) as wire:
            client = self.client()
            with self.assertRaises(TimeoutError):
                client.ask("scope", "ticket", ROWS)
            self.assertTrue((self.ledger / "0000.debit").is_file())
            with self.assertRaises(ValueError):
                self.client()
            with self.assertRaises(ValueError):
                client.ask("scope", "ticket", ROWS)
            self.assertEqual(wire.call_count, 1)

    def test_reuse_only_same_question_even_after_restart(self):
        with patch("discovery.online.send", return_value={"proposals": [ADJ]}) as wire:
            first = self.client()
            result = first.ask("job", "same", ROWS)
            result["proposals"].clear()
            frozen = self.client(0)
            self.assertEqual(frozen.ask("job", "same", ROWS), {"proposals": [ADJ]})
            self.assertEqual((first.sent, frozen.reused, frozen.sent), (1, 1, 0))
            for s, t, r in [
                ("other", "same", ROWS),
                ("job", "new", ROWS),
                ("job", "same", ROWS[:1]),
            ]:
                with self.assertRaises(ValueError):
                    frozen.ask(s, t, r)
            wire.assert_called_once_with(ROWS, ROUTE)

    def test_route_contract_and_permanent_cap(self):
        with patch("discovery.online.send", return_value={"error": "timeout"}) as wire:
            one = self.client(2)
            for i in range(2):
                one.ask("job", str(i), ROWS)
            self.assertEqual(one.ask("job", "0", ROWS), {"error": "timeout"})
            with self.assertRaises(ValueError):
                self.client().ask("job", "third", ROWS)
            self.assertEqual(wire.call_count, 2)
        for route, contract, cap in [
            ("b" * 64, "authorized", 2),
            (ROUTE, "other", 2),
            (ROUTE, "authorized", 3),
        ]:
            with self.assertRaises(ValueError):
                Ledger(self.ledger, route, contract, cap, 0)

    def test_unbound_or_modified_receipt(self):
        save(self.ledger.with_suffix(".json"), {"other": True})
        with patch("discovery.online.send", return_value={"proposals": []}):
            self.client().ask("a", "b", ROWS)
        r = self.ledger / "0000.reply"
        result = load(r)
        result["result"] = {"proposals": [ADJ]}
        r.write_text(encode(result), "utf8")
        with self.assertRaises(ValueError):
            self.client()
        (self.ledger / "terms.json").unlink()
        with self.assertRaises(ValueError):
            self.client()

    def test_duplicate_fields_refused(self):
        p = self.root / "receipt"
        p.write_text('{"ticket":"a","ticket":"b"}', "utf8")
        with self.assertRaises(ValueError):
            load(p)

    def test_tape_binds_order_and_refuses_omissions(self):
        with patch("discovery.online.send", return_value={"proposals": [ADJ]}):
            t = Tape(self.client())
            expected = t.ask("scope", "ticket", ROWS)
        other = Tape(saved=t.entries)
        with self.assertRaises(AssertionError):
            other.report()
        with self.assertRaises(AssertionError):
            other.ask("scope", "ticket", ROWS[::-1])
        self.assertEqual(other.ask("scope", "ticket", ROWS), expected)
        self.assertEqual(other.report(), t.report())
        with self.assertRaises(AssertionError):
            other.ask("scope", "ticket", ROWS)

    def test_unsafe_output_and_timeout_never_leak_raw_text(self):
        for stdout in (
            b"secret",
            b"DISCOVERY_RESULT not-json",
            b'DISCOVERY_RESULT {"error":"secret"}',
            b'DISCOVERY_RESULT {"proposals":[]}\nDISCOVERY_RESULT {"proposals":[]}',
        ):
            with patch("discovery.online._runtime", return_value="dummy"), patch(
                "discovery.online.subprocess.run", return_value=CompletedProcess([], 0, stdout)
            ):
                self.assertEqual(send(ROWS, ROUTE), {"error": "unresolved"})
        with patch("discovery.online._runtime", return_value="dummy"), patch(
            "discovery.online.subprocess.run", side_effect=TimeoutExpired("dummy", 1)
        ):
            self.assertEqual(send(ROWS, ROUTE), {"error": "unresolved"})

    def test_exact_payload_and_no_ambient_credentials(self):
        wire = CompletedProcess([], 0, b'DISCOVERY_RESULT {"proposals":[]}\n')
        with patch.dict("os.environ", {"FAKE_KEY": "unknown"}), patch(
            "discovery.online._runtime", return_value="dummy"
        ), patch("discovery.online.subprocess.run", return_value=wire) as launch:
            self.assertEqual(send(ROWS, ROUTE), {"proposals": []})
            env = launch.call_args.kwargs["env"]
            self.assertEqual(parse_json(env["DISCOVERY_INPUT"]), {"rows": ROWS, "route": ROUTE})
            self.assertNotIn("FAKE_KEY", env)

    def cli(self, *args: object) -> Data:
        buf = StringIO()
        with redirect_stdout(buf):
            main([str(v) for v in args])
        return parse_json(buf.getvalue())

    def test_offline_steps_then_commit(self):
        t = job(1, False)
        path = self.root / "brief.json"
        save(path, t)
        agent = Agent()
        r = operate(agent.begin(t), lambda kind, scope, key, x: both(x))
        with patch("discovery.online.connection", side_effect=AssertionError):
            self.assertEqual(self.cli(path)["status"], "deliver")
            save(self.root / "prefix", [[] for j in t["work"]["queue"]])
            save(self.root / "unfinished", r["receipts"][:-1])
            stage = self.cli(
                path, "--receipts", self.root / "unfinished", "--prefixes", self.root / "prefix"
            )
            self.assertEqual(stage["status"], "dispatch")
            self.assertTrue(all(item["item"] for item in stage["next_items"]))
            save(self.root / "receipts", r["receipts"])
            out = self.cli(
                path, "--receipts", self.root / "receipts", "--commit-to", self.root / "saved"
            )
            self.assertEqual(out["committed"], Agent.load(load(self.root / "saved")).version)

    def test_cli_call_is_explicit_and_recoverable(self):
        t = job()
        path = self.root / "brief"
        save(path, t)
        agent = Agent()
        step = agent.begin(t).decide()
        save(
            self.root / "receipts",
            [{"ticket": step["ticket"], "values": [both(x) for x in step["inputs"]]}],
        )
        flags = ["--cognix", "--ledger", self.ledger, "--write-receipts"]
        with patch("discovery.online.connection", return_value={"route": ROUTE}), patch(
            "discovery.online.send", return_value={"proposals": [ADJ]}
        ) as wire:
            with self.assertRaises(ValueError):
                self.cli(path, *flags, self.root / "unused")
            for n in ("a", "b"):
                report = self.cli(path, "--receipts", self.root / "receipts", *flags, self.root / n)
                self.assertEqual(report["purpose"], "validate")
                self.assertEqual(len(load(self.root / n)), 2)
            self.assertEqual(wire.call_count, 1)
