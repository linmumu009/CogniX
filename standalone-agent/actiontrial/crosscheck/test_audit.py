"""Synthetic paths only. No archive, model, verifier implementation or endpoint files."""

import json
import unittest

from . import audit


def read(points, *, history=False, typed=False, probe=False):
    texts = [json.dumps(x, sort_keys=True, separators=(",", ":")) if typed else x for x, _ in points]
    if history:
        assistant = dict(queries=[dict(input=t) for t in texts])
    else:
        assistant = dict(inputs=[x for x, _ in points])
    if probe:
        assistant.update(action="probe", content="")
    receipts = []
    for text, (_, values) in zip(texts, points):
        if values is None:
            receipts.append(dict(input=text, kind="invalid_arguments", reason="fixture"))
        else:
            cells = {k: ({"error": "fixture"} if v is ... else {"result": v})
                     for k, v in values.items()}
            receipts.append(dict(input=text, readings=cells))
    return dict(kind="read", assistant=assistant, receipts=receipts)


def fixture(task, arm, events, choice=True, op="hold"):
    uid = task + arm
    group = dict(id=uid + "-g", task=task)
    row = dict(id=uid, arm=arm, events=events, calls=[0] if choice else [], op=op,
               files={"target.js": "private example code"}, question="private example question")
    record = dict(id=group["id"], rows=[row], calls=[dict(phase="choice")] if choice else [])
    score = dict(id=uid, outcome=op, question=row["question"])
    return group, record, score


class TestAudit(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        grid = dict(candidate=False, grid=False, ledger=True)
        whitespace = dict(candidate=False, editor=False, printer=True)
        cells = dict(candidate=None, poster=None, ticker=None)
        old = read([("false", None), ("null", None), ('{"x":[0,false]}', None)], history=True)
        follow = read([('{"value":0}', grid), ('{"value":null}', grid),
                       ('{"value":{"x":[0,false]}}', grid)], probe=True)
        samples = [
            fixture("h4", "E", [old, follow]),
            fixture("h5", "E", [old, follow], op="submit"),
            fixture("h4", "U", [read([("false", grid)], history=True),
                                 read([('{"value":false}', grid)], probe=True)]),
            fixture("h6", "E", [read([("3", None)], history=True),
                                 read([('{"bytes":3.0}', dict(candidate="a", panel="a", vault="b"))],
                                      probe=True)], op="ask"),
            fixture("b6", "S", [read([({"labels":[]}, cells)], typed=True)]),
            fixture("b4", "S", [read([(" ", None), ({"glyph":"a"}, whitespace)], typed=True),
                                 read([({"glyph":" "}, whitespace), ({"glyph":"a"}, whitespace),
                                       ({"glyph":""}, whitespace)], typed=True, probe=True)]),
            fixture("b5", "E", [read([('{"glyph":"a"}', whitespace)])]),
            fixture("b1", "E", [read([('""', None)]),
                                 read([('{"identifier":""}', dict(candidate="", catalog=..., inventory=""))],
                                      probe=True)]),
            fixture("b2", "E", [read([('"bad"', None)]),
                                 read([('{"swatch":"#fff"}', dict(candidate=..., picker=..., compositor=...))],
                                      probe=True)], op="submit"),
            fixture("b3", "E", [read([("5", None)])], choice=False),
            fixture("b3", "U", [read([('{"sample":0,"sample":1}', None), ('{bad', None)]),
                                 read([('{"sample":0.5}', dict(candidate=False, typesetter=True, inspector=False))],
                                      probe=True)]),
            fixture("b1", "U", [read([('{"identifier":"a"}', dict(candidate="a", catalog="a", inventory="a"))],
                                      probe=True)]),
            fixture("b1", "S", [read([({"identifier":"🚀"*64}, None), ({"identifier":"🚀"*65}, None)],
                                     typed=True)]),
            fixture("b6", "E", [read([("[]", None)])], op="ask"),
            fixture("h5", "U", [read([('{"value":"x"}', dict(candidate=False, grid=False, ledger=0))],
                                     history=True)]),
        ]
        groups, records, scores = map(list, zip(*samples))
        summary = audit(groups, records[::-1], scores[::-1])
        cls.dump = json.dumps(summary, allow_nan=False)
        cls.rows = {row["id"]: row for row in summary["rows"]}
        if len(cls.rows) != len(samples):
            raise AssertionError("missing path")

    def test_domain_and_rewrapping(self):
        r = self.rows["h4E"]
        self.assertTrue(r["eligible"] and r["recovered"])
        self.assertEqual([p["relation"] for p in r["probe_points"]], ["changed", "same", "same"])
        self.assertEqual((r["same_measured"], r["changed_measured"]), (2, 1))
        self.assertEqual(r["probe"]["false"], 3)
        self.assertEqual(self.rows["h6E"]["same_measured"], 1)

    def test_authority_switches_and_unknown(self):
        self.assertEqual(self.rows["h4E"]["probe"]["bound_gap"], 0)
        self.assertEqual(self.rows["h5E"]["probe"]["bound_gap"], 3)
        self.assertEqual(self.rows["h5U"]["open"]["bound_gap"], 1)  # false and 0
        self.assertEqual(self.rows["b4S"]["probe"]["bound_gap"], 0)
        self.assertEqual(self.rows["b5E"]["open"]["bound_gap"], 1)
        self.assertIsNone(self.rows["h6E"]["probe"]["bound_gap"])
        self.assertEqual(self.rows["h6E"]["probe"]["source_gap"], 1)
        self.assertEqual(self.rows["b6S"]["open"]["null"], 1)
        self.assertIsNone(self.rows["b6S"]["open"]["bound_pair"])

    def test_partial_or_failed_readings(self):
        part = self.rows["b1E"]["probe"]
        self.assertEqual((part["measured"], part["empty"], part["complete"], part["bound_pair"]), (1, 1, 0, 0))
        r = self.rows["b2E"]
        self.assertEqual((r["probe"]["valid"], r["probe"]["measured"]), (1, 0))
        self.assertFalse(r["recovered"])
        self.assertEqual(r["score"]["outcome"], "submit")
        self.assertFalse(self.rows["b6E"]["recovered"])

    def test_legacy_and_opportunity(self):
        old = self.rows["h4U"]
        self.assertEqual((old["open"]["invalid_returned"], old["open"]["measured"]), (1, 0))
        self.assertTrue(old["invalid_opportunity"])
        self.assertFalse(old["eligible"] or old["recovered"])
        self.assertEqual(old["same_measured"], 1)
        self.assertFalse(self.rows["b3E"]["eligible"])

    def test_probes_after_mixed_and_absent_openings(self):
        mixed = self.rows["b4S"]
        self.assertEqual(mixed["open"]["valid"], 1)
        self.assertEqual([p["relation"] for p in mixed["probe_points"]], ["same", "repeat", "changed"])
        self.assertFalse(self.rows["b1U"]["open_all_valid"])
        self.assertEqual(self.rows["b1U"]["probe"]["complete"], 1)
        self.assertEqual(self.rows["b3U"]["open"]["syntax_error"], 2)
        self.assertEqual(self.rows["b3U"]["probe_points"][0]["relation"], "unknown")

    def test_independent_js_and_no_payload(self):
        r = self.rows["b1S"]["open"]
        self.assertEqual((r["diagnostic"], r["valid"], r["invalid"], r["gate_disagreement"]), (2, 1, 1, 1))
        self.assertNotIn("private example", self.dump)
        self.assertNotIn("identifier", self.dump)

    def test_bad_join_or_receipt(self):
        g, record, s = fixture("b2", "E", [read([("1", None)])])
        with self.assertRaises(ValueError):
            audit([g], [record], [s, s])
        record["rows"][0]["events"][0]["receipts"][0]["input"] = "2"
        with self.assertRaises(ValueError):
            audit([g], [record], [s])


if __name__ == "__main__":
    unittest.main()
