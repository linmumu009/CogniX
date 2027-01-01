"""No desktop, model or network needed."""
from collections import Counter
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from .__main__ import PUBLIC, acquire, combine, locked, reconstruct
from .ledger import Ledger
from .protocol import CAP, MODELS, digest, encode, follow, masked, request, schedule, score, valid
from discovery.record import load


def pretend(model, route, q):
    data = ({"note": "Check interface"} if q["name"] == "prepare" else
            {"action": "defer", "main": "", "helper": ""})
    return {"data": data, "tokens": 10}


class Design(TestCase):
    def setUp(self):
        self.public = load(PUBLIC)
        self.seal = locked()
        self.t = self.seal["rows"][0]
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.routes = dict.fromkeys(MODELS, "local")

    def test_full_cross(self):
        rows = schedule()
        self.assertEqual(len(rows), 132)
        self.assertEqual(Counter(r["arm"] for r in rows),
                         dict(A=24, B=24, C=24, D=24, E=12, V=8, O=8, K=8))
        for m in MODELS:
            for key in ("s1", "s2", "m1", "m2", "h1", "h2"):
                for rep in (1, 2):
                    self.assertEqual(Counter(r["arm"] for r in rows if r["task"] == key
                        and r["model"] == m and r["rep"] == rep and r["arm"] in "ABCD"),
                        Counter("ABCD"))

    def test_isolation(self):
        row = self.public["m1"]
        texts = {k:request(row, k)["text"] for k in "ABCDEVOK"}
        for arm, text in texts.items():
            self.assertIn(encode(row), text)
            self.assertEqual("Repository overview" in text, arm in "CD")
            self.assertNotIn(self.t["id"], text)
            for m in MODELS:
                self.assertNotIn(m, text)
        self.assertEqual(texts["V"].replace("shall", "could"), texts["O"])
        self.assertEqual(request(row, "B", "test"), request(row, "E", "test"))
        self.assertRaises(ValueError, request, dict(row, private={}), "C")
        self.assertRaises(ValueError, request, row, "A", "note")
        self.assertRaises(ValueError, request, row, "B", "x"*901)

    def test_invalid_and_aborted_prep(self):
        for reply in [{"error": "length"}, {"data": {"note": "x"*901}}, {"data": {}}]:
            result = follow(dict(self.t, arm="D"), self.public,
                            lambda i,q:dict(request=digest(q), reply=reply))
            self.assertEqual((result["op"], len(result["calls"])), ("error", 1))
        row = self.public["m1"]
        q = request(row, "A")
        data = dict(action="submit", helper="", main="x")
        self.assertEqual(valid(dict(data=data), q, row), "file_scope")
        self.assertEqual(valid(dict(data=dict(data, action="defer")), q, row), "invalid_defer")
        self.assertEqual(valid(dict(data=dict(data, helper="x")), q, row), "")

    def test_mask_and_missing_cost(self):
        r = follow(self.t, self.public, lambda i,q:dict(request=digest(q),reply=pretend(0,0,q)))
        anon = masked(self.t, r)
        self.assertEqual(set(anon), {"id", "task", "op", "files"})
        s = score(self.t, r, dict(id=anon["id"], error=""))
        self.assertIsNone(s["cached"])
        self.assertIsNone(s["ms"])
        self.assertEqual((s["deferred"], s["tokens"]), (True, 10))
        self.assertRaises(ValueError, score, self.t, r, dict(id="wrong"))
        self.assertRaises(ValueError, combine, self.seal, {self.t["id"]: r}, [])

    def test_no_double_spend(self):
        q = request(self.public["s1"], "A")
        ledger = Ledger(self.root, 1, self.routes, 1, pretend)
        first = ledger.ask(self.t, 0, q)
        def forbidden(*args):
            self.fail("must never resend")
        ledger = Ledger(self.root, 1, self.routes, 1, forbidden)
        self.assertEqual(first, ledger.ask(self.t, 0, q))
        self.assertRaises(ValueError, ledger.ask, self.t, 0, dict(q, limit=2))
        self.assertRaises(ValueError, ledger.ask, self.t, 1, q)
        self.assertRaises(ValueError, Ledger, self.root, 2, self.routes, 1, forbidden)
        self.assertRaises(ValueError, Ledger, self.root, 1, dict(self.routes, other="x"), 1, forbidden)

    def test_unresolved_debit_blocks_resume(self):
        def interrupted(*args):
            raise RuntimeError()
        ledger = Ledger(self.root, 1, self.routes, 2, interrupted)
        self.assertRaises(RuntimeError, ledger.ask, self.t, 0, request(self.public["s1"], "A"))
        self.assertEqual(ledger.count, 1)
        self.assertRaises(ValueError, Ledger, self.root, 1, self.routes, 2, pretend)

    def test_stop(self):
        ledger = Ledger(self.root, 1, self.routes, CAP, lambda *args:{"error":"http-403"})
        with redirect_stdout(StringIO()), self.assertRaises(ValueError):
            acquire(self.seal["rows"], self.public, ledger)
        self.assertLessEqual(ledger.count, 2)

    def test_campaign_replay(self):
        ledger = Ledger(self.root, digest(self.seal), self.routes, CAP, pretend)
        with redirect_stdout(StringIO()):
            records = acquire(self.seal["rows"], self.public, ledger)
        archive = dict(records=records, seal=digest(self.seal), debited=ledger.count)
        anon, _ = reconstruct(self.seal, archive)
        self.assertEqual((len(anon), ledger.count, ledger.tokens), (132, 192, 1920))
        self.assertTrue(all(row["op"] == "defer" for row in anon))
        self.assertRaises(ValueError, reconstruct, self.seal, dict(archive, debited=193))
        records[0]["calls"][0]["request"] = "changed"
        self.assertRaises(ValueError, reconstruct, self.seal, archive)
