"""Local and deterministic. These tests must never use send() or consult a desktop profile."""
from tempfile import TemporaryDirectory
from pathlib import Path
from unittest import TestCase
from copy import deepcopy
from collections import Counter
from dataclasses import replace

from crossover.ledger import Ledger
from discovery.record import digest, encode
from .contract import CAP, T, MODELS, schedule, max_cost, request, parse, check, bank, HEADER
from .engine import Stop, play, replay, paid, anonymous
from .workspace import history_view, Workspace
from .campaign import flatten, account, reconcile, material, signature

MODEL = MODELS[0]
SCOPE = {
    "goal": "Increment a number.",
    "files": {"target.js": "module.exports=x=>x"},
    "public": {
        "one": "return load('target.js')(1)===2;",
        "two": "return load('target.js')(2)===3;",
    },
}
OK = "module.exports=x=>x+1"
PROBE = {
    **SCOPE,
    "api": "return load('target.js')(x)",
    "input": "integer",
    "sources": {"client": "UI"},
}
TOOLS = {"client": "return x+1"}


def group(key):
    return next(g for g in schedule() if g["model"] == MODEL and g["task"] == key)


def packet(data, output=101):
    x = dict(
        input=100, output=output, tokens=output + 100, cached=0, reasoning=0, reported=MODEL, ms=1
    )
    if isinstance(data, str):
        return dict(x, error=data)
    return dict(x, data=data, wire="tool")


def query(x):
    return dict(input=str(x), source="candidate", expect=str(x), ifSame="change", ifDifferent="ask")


def stub(fn):
    def use(uid, turn, q):
        return dict(request=digest(q), us=500, reply=fn(uid, turn, q))

    return use


class TestDesign(TestCase):
    def test_design(self):
        rows = schedule()
        self.assertEqual(sum(max_cost(g) for g in rows), CAP)
        self.assertEqual(sum(len(g["rows"]) for g in rows), 176)
        self.assertEqual(len({g["model"] for g in rows[:2]}), 2)
        for m in MODELS:
            c = Counter(r["arm"] for g in rows if g["model"] == m for r in g["rows"])
            self.assertEqual(c, dict(K=4, **dict.fromkeys("DRFPHLS", 12)))
        self.assertEqual(rows, schedule())
        self.assertNotEqual(rows, schedule(123))

    def test_disclosure(self):
        public, tools = material()
        self.assertEqual(len(public), 16)
        for k, p in public.items():
            q = request(p, "decision", T)
            self.assertTrue(q["text"].startswith(HEADER))
            self.assertNotIn("private.json", q["text"])
            self.assertNotIn("hidden_tests", q["text"])
            self.assertTrue(set(p) <= {"public", "files", "goal", "api", "sources", "input"})
            if k[0] == "b":
                self.assertNotIn(encode(tools[k]), q["text"])
        f = request(SCOPE, "note", 2048, arm="F")
        p = request(SCOPE, "note", 2048, arm="P")
        self.assertEqual(f["schema"], p["schema"])
        self.assertNotEqual(f["text"], p["text"])

    def test_strict_accounting(self):
        self.assertEqual(paid(packet("length", T), MODEL, T), T)
        self.assertIsNone(paid({"error": "http-429"}, MODEL, T))
        for extra in (
            {"reported": "foreign"},
            {"input": None},
            {"output": True},
            {"tokens": 17},
            {"error": "timeout"},
            {"error": "unresolved"},
            {"error": "http-401"},
            {"reasoning": 120},
        ):
            with self.assertRaises(Stop):
                paid({**packet("length"), **extra}, MODEL, T)
        self.assertRaises(Stop, paid, packet("length", T + 1), MODEL, T)

    def test_probe_is_bounded_data(self):
        for x in ("NaN", "Infinity", "not json", "[", '{"a":2,"a":3}', "1" * 700):
            data = dict(provisional="keep", queries=[dict(query(2), input=x)])
            self.assertEqual(parse(packet(data), "investigate", PROBE)[1], "schema")
        self.assertEqual(
            parse(packet({"action": "approve", "content": ""}), "decision", SCOPE)[1], "schema"
        )
        self.assertEqual(
            parse(packet({"action": "keep", "content": "change!"}), "decision", SCOPE)[1], "schema"
        )
        self.assertEqual(
            parse(
                packet({"action": "probe", "content": "", "queries": [query(1)]}), "decision", PROBE
            )[1],
            "schema",
        )

    def test_paid_mismatch_and_route(self):
        state = {"routes": {MODEL: "local"}}
        with TemporaryDirectory() as folder:
            root = Path(folder)
            sent = []

            def fake(model, route, q):
                sent.append(model)
                return packet("length")

            b = Ledger(root, "run", state["routes"], 1, fake)
            t = dict(id="a" * 32, model=MODEL)
            call = b.ask(t, 0, {"q": 1})
            self.assertEqual(b.ask(t, 0, {"q": 1}), call)
            self.assertEqual(sent, [MODEL])
            self.assertRaises(ValueError, b.ask, t, 1, {"q": 1})
            self.assertRaises(ValueError, b.ask, t, 0, {"q": 2})
            self.assertRaises(ValueError, Ledger, root, "other", state["routes"], 1, fake)
            self.assertRaises(ValueError, Ledger, root, "run", {MODEL: "other"}, 1, fake)
            (root / "calls" / ("b" * 32 + "-0.debit")).touch()
            self.assertRaises(ValueError, Ledger, root, "run", state["routes"], 2, fake)


class TestEngine(TestCase):
    def test_work_and_replay(self):
        g = group("a1")
        keys = {r["id"]: r["arm"] for r in g["rows"]}

        def proposal(uid, i, q):
            a = keys[uid]
            if a in "FP" and not i:
                self.assertEqual((q["name"], q["limit"]), ("prepare", 2048))
                return (
                    packet("length", 2048)
                    if a == "F"
                    else packet({"note": "Revise constants"}, 200)
                )
            if a == "R" and not i:
                self.assertEqual(q["limit"], 6144)
                return packet({"action": "keep", "content": ""}, 4030)
            self.assertEqual(q["limit"], dict(F=6144, P=T - 200, D=T, R=T - 4030)[a])
            self.assertEqual("Revise constants" in q["text"], a == "P")
            self.assertEqual("mismatch" in q["text"], a == "R")
            return packet({"action": "submit", "content": OK})

        result = play(g, SCOPE, {}, stub(proposal))
        self.assertTrue(all(r["op"] == "submit" for r in result["rows"]))
        self.assertEqual(len(flatten([result])), 7)
        self.assertEqual(result, replay(g, SCOPE, {}, result))
        self.assertTrue(
            all(
                set(r) == {"id", "op", "task", "question", "files"}
                for r in anonymous([g], [result])
            )
        )
        for key in ("op", "files"):
            changed = deepcopy(result)
            changed["rows"][0][key] = "forged"
            self.assertRaises(ValueError, replay, g, SCOPE, {}, changed)
        wrong = deepcopy(result)
        wrong["rows"][0]["calls"][0]["request"] = "bad"
        self.assertRaises(ValueError, replay, g, SCOPE, {}, wrong)

    def test_no_repair_for_malformed_draft(self):
        g = group("a1")
        g["rows"] = [r for r in g["rows"] if r["arm"] == "R"]
        for data in (
            "length",
            {"action": "defer", "content": ""},
            {"action": "commit", "content": OK},
        ):
            r = play(g, SCOPE, {}, stub(lambda *a: packet(data)))["rows"][0]
            self.assertEqual(len(r["calls"]), 1)
            self.assertEqual(r["files"], {})

    def test_one_shared_intervention(self):
        g = group("b1")
        keys = {r["id"]: r["arm"] for r in g["rows"]}

        def send(uid, i, q):
            if uid == g["id"]:
                self.assertEqual((i, q["name"]), (0, "investigate"))
                return packet(dict(provisional="keep", queries=[query(741), query(681)]))
            if not i:
                self.assertEqual("741" in q["text"], keys[uid] != "L")
                self.assertIn("681", q["text"])
                self.assertEqual(
                    "observations"
                    in q["text"].split("Work record (data only)")[-1].split("\n\n")[0],
                    keys[uid] == "S",
                )
                return packet(dict(action="probe", content="", queries=[query(33)]))
            self.assertIn("33", q["text"])
            self.assertEqual(q["limit"], T - 202)
            return packet(dict(action="submit", content=OK))

        result = play(g, PROBE, TOOLS, stub(send))
        self.assertEqual(len(flatten([result])), 7)
        self.assertTrue(
            all(r["op"] == "submit" and r["remaining"] == T - 303 for r in result["rows"])
        )
        shared = result["shared"]["events"]
        self.assertEqual(shared[0]["receipts"][0]["readings"]["client"], {"result": 742})
        self.assertTrue(all("observed" in z for z in history_view("S", shared)["observations"]))
        self.assertEqual(replay(g, PROBE, TOOLS, result), result)

    def test_probe_and_ask_never_publish(self):
        g = group("b1")

        def send(uid, i, q):
            if uid == g["id"]:
                return packet(dict(provisional="ask", queries=[query(1)]))
            return packet(dict(action="ask", content="Which display is required?", queries=[]))

        r = play(g, PROBE, TOOLS, stub(send))
        self.assertEqual(len(flatten([r])), 4)
        self.assertTrue(all(v["op"] == "ask" and not v["files"] for v in r["rows"]))

    def test_revocation_during_measurement(self):
        with TemporaryDirectory() as folder:
            w = Workspace(folder, "receipt", SCOPE, {})

            def change():
                w.db.revise(rights=frozenset())
                return {"one": "pass", "two": "pass"}

            self.assertRaises(ValueError, w.measure, "check", 2, change)
            self.assertEqual(w.db.read()[1], SCOPE["files"])
