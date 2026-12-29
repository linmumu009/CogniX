"""Strong local search, abstention and physical side effects."""

from __future__ import annotations

from pathlib import Path
from random import Random
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import MagicMock, patch

from checks.discovery import physical, release
from checks.discovery.oracle import checked
from checks.discovery.worlds import project
from discovery.agent import Agent
from discovery.operate import operate
from discovery.search import Router, expressions
from .test_discovery import both, starter


class RouteTests(TestCase):
    def test_search_wins_without_external_access(self):
        desktop = MagicMock()
        router = Router(desktop)
        r = checked(Agent(), project(Random(42), "r", funded=True, count=12), both, router)
        self.assertEqual((router.local_calls, router.model_calls), (1, 0))
        self.assertEqual(r["study_calls"], 1)
        self.assertTrue(r["tested"])
        desktop.ask.assert_not_called()
        self.assertEqual(len(expressions()), 540)

    def test_route_decided_once_without_using_grades(self):
        desktop = MagicMock()
        desktop.ask.return_value = {"proposals": []}
        router = Router(desktop)
        easy = starter()["observations"]
        hard = [[x, int("101" in x)] for x, y in easy]
        self.assertTrue(router.ask("A", "k1", easy)["proposals"])
        self.assertFalse(router.ask("A", "k2", hard)["proposals"])
        desktop.ask.assert_not_called()
        router.ask("B", "k3", hard)
        router.ask("B", "k4", easy)
        self.assertEqual((router.local_calls, router.model_calls), (2, 2))
        self.assertEqual(desktop.ask.call_count, 2)

    def test_expensive_call_needs_room_for_review(self):
        t = project(Random(25), "r", funded=True, count=12)
        t["study"]["budget"] = 119
        desk = MagicMock()
        r = checked(Agent(), t, both, desk)
        self.assertEqual(r["study_stop"], "budget")
        self.assertIsNone(r["tested"])
        desk.ask.assert_not_called()

    def test_still_deliver_on_provider_failure(self):
        desk = MagicMock()
        desk.ask.return_value = {"error": "http-429"}
        t = project(Random(25), "r", funded=True, count=16)
        r = checked(Agent(), t, both, desk)
        self.assertEqual(r["study_calls"], 1)
        self.assertEqual(r["study_stop"], "http-429")
        self.assertFalse(r["tested"])
        self.assertGreater(r["delivery_spent"], 0)
        self.assertEqual(r["study_cost"], 56)

    def test_public_manifest_not_sent(self):
        desk = MagicMock()
        desk.ask.return_value = {"proposals": []}
        t = project(Random(25), "private", funded=True, count=15)
        s = Agent().begin(t)
        r = operate(s, lambda kind, scope, item, x: both(x), desk)
        self.assertEqual(r["study_calls"], 1)
        _, ticket, payload = desk.ask.call_args.args
        self.assertEqual(payload, starter()["observations"])
        self.assertNotIn("private", ticket)
        self.assertNotIn("private", repr(payload))

    def test_file_witness(self):
        with TemporaryDirectory() as d:
            p = Path(d) / "sample.xml"
            self.assertEqual(physical.read(p, "1010", "1", 0, False), 0)
            self.assertEqual(physical.read(p, "1010", "1", 0, True), 1)
            self.assertEqual(physical.read(p, "0010", "0", 0, True), 1)
            self.assertEqual(physical.read(p, "0010", "0", 1, False), 0)
            self.assertEqual(physical.read(p, "1111", "0", 0, True), 0)

    def test_verify_cannot_overwrite_a_failed_round(self):
        with TemporaryDirectory() as d:
            p = Path(d) / "result"
            release.put(p, "original", True)
            for write in (True, False):
                with self.assertRaises(AssertionError):
                    release.put(p, "replacement", write)
            self.assertEqual(p.read_text(), "original")

    def test_plan_fails_before_accessing_model_if_code_changed(self):
        with patch("checks.discovery.release.load", return_value={"sources": {}}), patch(
            "checks.discovery.release.sources", return_value={"code": "new"}
        ), patch("discovery.online.connection", side_effect=RuntimeError) as conn:
            with self.assertRaises(AssertionError):
                release.run(online=True, allowance=1)
            conn.assert_not_called()
