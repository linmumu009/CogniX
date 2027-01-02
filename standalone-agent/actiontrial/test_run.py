"""Focused offline tests. No saved desktop connection needed."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from crossover.ledger import Ledger
from discovery.record import digest, save
from fieldtrial.engine import Stop
from .design import MODELS, bank, schedule, active
from .preflight import boundaries
from .run import Group, spent, settings, replay
from .wire import request, inspect, problem


def reply(m, data, limit=600, reasoning=200):
    return dict(
        reported=m,
        data=data,
        input=50,
        output=limit,
        tokens=limit + 50,
        reasoning=reasoning,
        items=int(reasoning > 0),
    )


def demo(task, arms, callback):
    cases = bank()
    case = next(
        v for v in cases.values() if v.task == task and bool(v.historical) == task.startswith("h")
    )
    g = deepcopy(
        next(
            g
            for g in schedule()
            if g["task"] == task
            and (
                not case.historical
                or g["opening"]
                and cases[g["opening"]].historical == case.historical
            )
        )
    )
    g["rows"] = [r for r in g["rows"] if r["arm"] in arms]
    gate = {m: dict(alternate="none", investigation="none") for m in MODELS}

    def ask(uid, n, q):
        return dict(us=17, request=digest(q), reply=callback(q, n, g["model"]))

    result = Group(g, case, gate, ask).run()
    replay(g, case, gate, result)
    return result


class SettingsTest(unittest.TestCase):
    def test_schedule(self):
        groups = schedule()
        self.assertEqual(groups, schedule())
        self.assertEqual(len(groups), 80)
        self.assertEqual(len({g["model"] for g in groups[:2]}), 2)
        self.assertEqual(sum(len(g["rows"]) for g in groups), 216)
        a = next(g for g in groups if g["task"] == "a1")
        default = active(a, {a["model"]: dict(alternate="")})
        self.assertEqual(sorted(r["arm"] for r in default), ["DF", "DR"])

    def test_meter(self):
        m = MODELS[0]
        self.assertIsNone(spent({"error": "timeout"}, m, 512))
        self.assertIsNone(spent({"error": "http-400"}, m, 512))
        for bad in (
            {"error": "stale"},
            {"error": "http-403"},
            {"reported": "other"},
            {"input": True},
            {"tokens": 1},
            {"reasoning": 1200},
            {"cached": 1000},
        ):
            with self.assertRaises(Stop):
                spent({**reply(m, {}), **bad}, m, 1024)

    def test_no_confirmation_from_ok_alone(self):
        groups = schedule()[:16]
        records = []
        for g in groups:
            e = g["rows"][0]["arm"]
            records.append(
                dict(
                    id=g["id"],
                    rows=[dict(op="submit")],
                    calls=[dict(effort=e, reply=reply(g["model"], {}))],
                )
            )
        self.assertFalse(settings(groups, records)[MODELS[0]]["alternate"])
        for record in records:
            c = record["calls"][0]
            if c["effort"] == "low":
                c["reply"]["echo"] = "low"
        self.assertEqual(settings(groups, records)[MODELS[0]]["alternate"], "low")
        for record in records:
            c = record["calls"][0]
            if c["effort"] == "none":
                c["reply"].update(items=0, reasoning=0)
        self.assertEqual(settings(groups, records)[MODELS[0]]["alternate"], "none")
        for record in records:
            c = record["calls"][0]
            if c["effort"] == "none":
                del c["reply"]["reasoning"]
        self.assertEqual(settings(groups, records)[MODELS[0]]["none_evidence"], "item-switch")

    def test_no_resend(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            m = MODELS[0]
            ledger = Ledger(
                root, "test", {m: "test"}, 1, transport=lambda *_: dict(error="timeout")
            )
            a = dict(id="a" * 32, model=m)
            q = {"x": 1}
            self.assertEqual(ledger.ask(a, 0, q), ledger.ask(a, 0, q))
            with self.assertRaises(ValueError):
                ledger.ask(a, 0, {"x": 2})
            with self.assertRaises(ValueError):
                ledger.ask(a, 1, q)
            with self.assertRaises(ValueError):
                Ledger(root, "other", {m: "test"}, 1)
            save(ledger.folder / "pending.debit", {})
            with self.assertRaises(ValueError):
                Ledger(root, "test", {m: "test"}, 2)


class InstrumentTest(unittest.TestCase):
    def test_public_contracts(self):
        self.assertGreater(boundaries()["n"], 200)
        for v in (False, None, ""):
            self.assertIsNone(problem("h5", dict(value=v)))
        self.assertTrue(problem("h5", False))
        for text in ["{", "NaN", '{"value":true,"value":false}']:
            self.assertFalse(inspect("h4", text)[2])

    def test_equal_headroom_after_same_expense(self):
        got = []

        def ask(q, n, m):
            got.append(q["limit"])
            return reply(m, dict(action="keep", content=""))

        r = demo("a1", ["DF", "DR"], ask)
        self.assertEqual(sorted(got), sorted([8192, 6144, 7592, 7592]))
        self.assertTrue(
            all(x["op"] == "hold" and x["reason"] == "public_failure" for x in r["rows"])
        )
        self.assertEqual(r["calls"][0]["request"] == r["calls"][2]["request"], False)

    def test_no_retry_after_unknown_or_length(self):
        for cls in ("timeout", "length", "format", "incomplete", "over"):

            def ask(q, n, m):
                if cls == "timeout":
                    return dict(error=cls)
                x = reply(m, {}, q["limit"] + int(cls == "over"))
                if cls != "over":
                    x["error"] = cls
                return x

            r = demo("a1", ["DR"], ask)
            self.assertEqual(len(r["calls"]), 1)
            self.assertEqual(r["rows"][0]["op"], "hold")

    def test_raw_history_and_corrected_probe(self):
        def ask(q, n, m):
            data = (
                dict(action="probe", inputs=['{"value":"0x1A"}'], content="")
                if not n
                else dict(action="keep", content="")
            )
            return reply(m, data)

        r = demo("h5", ["U", "E"], ask)
        self.assertEqual(len(r["calls"]), 4)
        raw, err = sorted(r["rows"], key=lambda z: z["arm"], reverse=True)
        self.assertEqual(raw["remaining"], err["remaining"])
        self.assertEqual(err["events"][0]["receipts"][0]["kind"], "invalid_arguments")
        self.assertNotIn("readings", err["events"][0]["receipts"][0])
        self.assertEqual(raw["events"][0]["receipts"][0]["readings"]["grid"], {"result": False})
        self.assertEqual(err["events"][1]["receipts"][0]["readings"]["grid"], {"result": True})
        self.assertEqual(err["events"][1]["receipts"][0]["readings"]["ledger"], {"result": False})
        self.assertEqual(err["tools"][0]["cells"], 3)

    def test_common_prefix_and_fork_at_second_probe(self):
        def ask(q, n, m):
            if q["name"] == "investigate":
                return reply(m, dict(inputs=['{"glyph":""}']))
            if not n:
                return reply(m, dict(action="probe", content="", inputs=['""', '{"glyph":"x"}']))
            return reply(m, dict(action="keep", content=""))

        r = demo("b4", ["U", "E"], ask)
        self.assertEqual(len(r["calls"]), 4)
        a, b = r["rows"]
        self.assertEqual(a["calls"][:2], b["calls"][:2])
        self.assertNotEqual(a["calls"][2], b["calls"][2])
        e = next(x for x in r["rows"] if x["arm"] == "E")
        self.assertEqual(e["events"][1]["receipts"][0]["kind"], "invalid_arguments")
        self.assertIn("readings", e["events"][1]["receipts"][1])

    def test_identical_legal_prefix_reuses_decision(self):
        def ask(q, n, m):
            if q["name"] == "investigate":
                return reply(m, dict(inputs=['{"glyph":"x"}']))
            return reply(m, dict(action="keep", content="", inputs=[]))

        r = demo("b4", ["U", "E"], ask)
        self.assertEqual(len(r["calls"]), 2)
        self.assertEqual(r["rows"][0]["calls"], r["rows"][1]["calls"])

    def test_typed_input_and_no_hidden_fields(self):
        case = bank()["b6"]
        raw = request(case, "open", "default", 2048)
        typed = request(case, "open", "default", 2048, typed=True)
        self.assertNotEqual(raw["schema"], typed["schema"])
        self.assertNotIn("hidden", typed["text"])
        self.assertNotIn("reference", typed["text"])

        def ask(q, n, m):
            if q["name"] == "investigate":
                return reply(m, dict(inputs=[{"labels": []}, {"labels": [False]}]))
            return reply(m, dict(action="ask", content="Which client should I use?", inputs=[]))

        r = demo("b6", ["S"], ask)
        ok, err = r["rows"][0]["events"][0]["receipts"]
        self.assertEqual(ok["readings"]["candidate"], {"result": None})
        self.assertEqual(err["kind"], "invalid_arguments")
        self.assertNotIn("readings", err)
