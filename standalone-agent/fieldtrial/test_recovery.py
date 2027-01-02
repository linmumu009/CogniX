"""Fault injection in fresh disposable workspaces. No desktop or live ledger."""
from copy import deepcopy
from unittest import TestCase

from discovery.record import digest
from .engine import Stop, play
from .recovery import inspect_stop, rebuild, resumed_group, timeout
from .test_field import SCOPE, PROBE, TOOLS, group, packet, stub


def timed_out(q):
    return dict(request=digest(q), us=180500000, reply={"error": "timeout", "ms": 180007})


class TestTimeout(TestCase):
    def test_note_never_reissued_unrelated_path_allowed(self):
        g = group("a1")
        g["rows"] = [r for r in g["rows"] if r["arm"] in ("P", "D")]
        g["rows"].sort(key=lambda r: r["arm"] != "P")
        uid = g["rows"][0]["id"]
        table = {}

        def obtain(k, i, q):
            self.assertNotIn((k, i), table)
            if k == uid:
                self.assertEqual(i, 0)
                row = timed_out(q)
            else:
                row = stub(
                    lambda *_: packet({"action": "submit", "content": "module.exports=x=>x+1"})
                )(k, i, q)
            table[k, i] = row
            return row

        with self.assertRaises(Stop):
            play(g, SCOPE, {}, obtain)
        self.assertEqual(len(table), 1)
        frozen = {(uid, 0): digest(table[uid, 0])}
        self.assertIsNone(rebuild(g, SCOPE, {}, table, frozen))

        def existing(k, i, q):
            return table[k, i] if (k, i) in table else obtain(k, i, q)

        record = resumed_group(g, SCOPE, {}, existing, frozen)
        self.assertEqual(len(table), 2)
        x, y = record["rows"]
        self.assertEqual(
            (x["op"], x["reason"], x["remaining"], x["tools"]), ("hold", "timeout", 0, [])
        )
        self.assertEqual(y["op"], "submit")
        self.assertEqual(rebuild(g, SCOPE, {}, table, frozen, record), record)
        with self.assertRaises(Stop):
            rebuild(g, SCOPE, {}, table, {})
        tampered = deepcopy(table)
        tampered[uid, 0]["reply"]["ms"] += 1
        with self.assertRaises(ValueError):
            rebuild(g, SCOPE, {}, tampered, frozen)
        with self.assertRaises(ValueError):
            rebuild(g, SCOPE, {}, dict([*table.items(), ((uid, 1), table[uid, 0])]), frozen)

    def test_shared_unknown_freezes_all_dependents(self):
        g = group("b1")
        src = {}

        def first(k, n, q):
            src[k, n] = timed_out(q)
            return src[k, n]

        with self.assertRaises(Stop):
            play(g, PROBE, TOOLS, first)
        frozen = {k: digest(c) for k, c in src.items()}
        r = rebuild(g, PROBE, TOOLS, src, frozen)
        self.assertEqual(r["shared"]["remaining"], 0)
        self.assertEqual([x["reason"] for x in r["rows"]], ["prefix_unfunded"] * 3)
        self.assertTrue(all(not x["calls"] and not x["files"] for x in r["rows"]))

    def test_late_failure_preserves_tool_receipts(self):
        g = group("a2")
        g["rows"] = [r for r in g["rows"] if r["arm"] == "R"]
        table = {}

        def fake(k, i, q):
            table[k, i] = (
                timed_out(q)
                if i
                else stub(lambda *_: packet(dict(action="keep", content="")))(k, i, q)
            )
            return table[k, i]

        with self.assertRaises(Stop):
            play(g, SCOPE, {}, fake)
        self.assertEqual(len(table), 2)
        record = rebuild(
            g, SCOPE, {}, table, {k: digest(c) for k, c in table.items() if timeout(c)}
        )
        path = record["rows"][0]
        self.assertEqual(
            (path["op"], len(path["calls"]), len(path["tools"]), path["files"]), ("hold", 2, 1, {})
        )
        self.assertFalse(path["events"][0]["published"])

    def test_no_foreign_or_short_receipt(self):
        k = ("a" * 32, 0)
        r = timed_out("packet")
        s = {"batch": 1}
        f = dict(
            seal=digest(s), keys=[list(k)], count=1, timed_out=[list(k)], receipts=digest([[k, r]])
        )
        self.assertEqual(inspect_stop(f, s, {k: r}), {k: digest(r)})
        with self.assertRaises(ValueError):
            inspect_stop(f, s, {k: dict(r, us=1000)})
        self.assertFalse(timeout(dict(r, reply={"error": "transport", "ms": 180000})))
        self.assertFalse(timeout(dict(r, reply={"error": "timeout", "ms": 800})))
        self.assertFalse(timeout(dict(r, reply={**r["reply"], "output": 0})))
