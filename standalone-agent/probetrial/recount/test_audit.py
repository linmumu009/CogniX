"""Synthetic books only. No recorded inputs or project implementation imports."""

from copy import deepcopy
import json
import unittest

from . import audit


def cell(x, conflict=False):
    a = {"value": {"b": [False, ""], "a": 2}}
    b = {"value": {"a": 2, "b": [0 if conflict else False, ""]}}
    return dict(x=x, read=[a, b, deepcopy(b), deepcopy(a)], us=[1, 2, 3, 4],
                wall=20, why="", parents=[], state="conflict" if conflict else "same")


def ledger(panel="new"):
    base = [False, 0, None, "", {"left": 1, "right": 2}, [1]]
    if panel == "archive":
        base = []
    rounds = 16 if panel == "new" else 8
    runs = []
    for n in range(rounds, 0, -1):
        for arm in "RULBA":
            xs = base if arm == "R" else list(range(1, 7))
            runs.append(dict(arm=arm, round=n, cells=[cell(x) for x in xs],
                             exhausted=not xs, prep=7, decision="open" if xs else "unknown"))
    return dict(panel=panel, rounds=rounds, items=[
        dict(id="a", binding=["d1", "d2"], prefix=[cell(x) for x in base], runs=runs)
    ])


class AuditTests(unittest.TestCase):
    def test_prefix_paid_once_and_no_early_stop(self):
        book = ledger()
        r, u, l, b, a = book["items"][0]["runs"][:5]
        r["cells"][4]["x"] = {"right": 2, "left": 1}
        r["cells"][0]["x"] = None  # R can reuse a previous point.
        u["cells"][0]["read"][2] = {"error": "timeout"}
        u["cells"][0]["state"] = "unknown"
        for i in [1, 4]:
            u["cells"][i] = cell(i + 1, True)
        u["decision"] = "block"
        l["cells"][1]["read"][3] = {"value": None}
        l["cells"][1]["state"] = l["decision"] = "unknown"
        b.update(cells=[cell(1)], exhausted=True, decision="unknown")
        a.update(cells=[cell(1), cell(2, True)], exhausted=True, decision="block")
        snapshot = deepcopy(book)
        out = audit(book)
        self.assertEqual(book, snapshot)
        self.assertEqual(out, json.loads(json.dumps(out)))
        regular = dict(runs=16, calls=384, us=960, wall=2032, block=0, open=16,
                       unknown=0, new=0, first=[0]*6, exhausted=0)
        hit = dict(regular, block=1, open=15, new=1, first=[0, 1, 0, 0, 0, 0])
        self.assertEqual(out, dict(items=1, base_calls=24, base_us=60, arms=dict(
            R=regular, U=hit, L=dict(regular, open=15, unknown=1),
            B=dict(regular, calls=364, us=910, wall=1932, open=15, unknown=1, exhausted=1),
            A=dict(hit, calls=368, us=920, wall=1952, exhausted=1))))

    def test_archive_no_prefix(self):
        result = audit(ledger("archive"))
        self.assertEqual(result["base_calls"], 0)
        self.assertEqual(result["arms"]["R"], dict(runs=8, calls=0, us=0, wall=56,
                         block=0, open=0, unknown=8, new=0, first=[0]*6, exhausted=8))

    def test_mirror_fixed_prefix_and_exact_exhaustion(self):
        book = ledger("mirror")
        result = audit(book)
        self.assertEqual(result["base_calls"], 24)
        self.assertTrue(all(t["runs"] == 8 for t in result["arms"].values()))
        item = book["items"][0]
        run = item["runs"][1]
        run.update(exhausted=True, decision="unknown")
        with self.assertRaisesRegex(ValueError, "exhausted/length"):
            audit(book)
        run["cells"].pop()
        self.assertEqual(audit(book)["arms"]["U"]["exhausted"], 1)
        run.update(exhausted=False, decision="open")
        with self.assertRaisesRegex(ValueError, "exhausted/length"):
            audit(book)
        run.update(exhausted=True, decision="unknown")
        item["prefix"].pop()
        with self.assertRaisesRegex(ValueError, "prefix"):
            audit(book)
        with self.assertRaisesRegex(ValueError, "rounds"):
            audit(dict(ledger("new"), panel="mirror"))

    def test_existing_block_and_unknown(self):
        book = ledger()
        item = book["items"][0]
        item["prefix"][1]["read"][0] = {"error": "timeout"}
        item["prefix"][1]["state"] = "unknown"
        for run in item["runs"]:
            run["decision"] = "unknown"
        self.assertEqual(audit(book)["arms"]["R"]["unknown"], 16)
        second = deepcopy(item)
        second["id"] = "b"
        second["prefix"][0] = cell(False, True)
        book["items"].append(second)
        for run in book["items"][0]["runs"] + second["runs"]:
            run["decision"] = "block"
            run["cells"][-1] = cell(run["cells"][-1]["x"], True)
        out = audit(book)
        self.assertEqual((out["items"], out["base_calls"], out["base_us"]), (2, 48, 120))
        for counts in out["arms"].values():
            self.assertEqual(counts["block"], 32)
            self.assertEqual(counts["new"], 16)
            self.assertEqual(counts["first"], [0, 0, 0, 0, 0, 16])

    def test_reject_inconsistencies(self):
        def corruptions(item, r, u, x):
            return [
                lambda: item["runs"].pop(),
                lambda: r.update(round=1),
                lambda: r.update(round=True),
                lambda: r.update(arm="Z"),
                lambda: r["cells"][0].update(x=1),
                lambda: x.update(x={"right": 2, "left": 1}),
                lambda: x.update(x=2),
                lambda: x.update(x=float("nan")),
                lambda: x.update(us=[1, 2, False, 4]),
                lambda: x.update(us=[1, 2, 3]),
                lambda: x.update(wall=-1),
                lambda: u.update(prep=1.0),
                lambda: x.pop("why"),
                lambda: x.update(parents=[None]),
                lambda: x["read"].pop(),
                lambda: x["read"][3].update(error="timeout"),
                lambda: x["read"][1].update(value=0),
                lambda: x.update(read=[{"value": None}, {"value": ""}]*2),
                lambda: x.update(read=[{"value": False}, {"value": 0},
                                       {"value": 0}, {"value": False}]),
                lambda: x.update(state="unknown"),
                lambda: u.update(decision="block"),
                lambda: u.update(exhausted=0),
                lambda: u["cells"].pop(),
                lambda: u["cells"].append(cell(7)),
                lambda: item["prefix"].pop(),
                lambda: item["binding"].pop(),
            ]

        template = ledger()
        for i in range(len(corruptions(None, None, None, None))):
            book = deepcopy(template)
            item = book["items"][0]
            r, u = item["runs"][:2]
            with self.subTest(i=i), self.assertRaises(ValueError):
                corruptions(item, r, u, u["cells"][0])[i]()
                audit(book)
        template["items"] *= 2
        with self.assertRaises(ValueError):
            audit(template)


if __name__ == "__main__":
    unittest.main()
