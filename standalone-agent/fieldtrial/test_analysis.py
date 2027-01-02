"""Small synthetic counterexamples for accounting and inference. Never open a live ledger."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from discovery.record import digest
from .analysis import compare, cost, overview, physical_cost, stage_limit_audit
from .authority_check import decision, report, summarize
from .budget import explain, mismatch
from .contract import MODELS, T
from .evaluation import bind, publish
from .shadow import UNKNOWN


def call(n=30, issue=""):
    return dict(
        us=40,
        issue=issue,
        phase="decision",
        limit=n,
        request="same",
        reply=dict(input=10, output=n, tokens=n + 10, cached=0, reasoning=n, ms=1),
    )


def row(key, arm, ok, delivery=True):
    return dict(
        group=key,
        arm=arm,
        id=key + arm,
        panel="a",
        model=MODELS[0],
        rep=1,
        repo=key,
        task=key,
        op="submit" if delivery else "ask",
        reason="committed" if delivery else "clarify",
        pass_task=ok,
        accepted=delivery and ok,
        correct_ask=ok and not delivery,
        wrong=delivery and not ok,
        hold=False,
        wrong_edit=False,
        delivery_task=delivery,
        version=None,
        extended=False,
        changed=False,
        issues={},
        retried=False,
        repaired=False,
        note_failed=False,
        cost=cost([call()], []),
    )


class TestStatistics(TestCase):
    def test_note_and_probe_are_not_repairs(self):
        from .analysis import retried_after_check

        broken = {"kind": "check", "fixable": True}
        for phase in ("optional", "decision"):
            path = {"calls": [{"phase": phase}, {}], "events": [broken]}
            self.assertTrue(retried_after_check(path))
            self.assertFalse(retried_after_check(dict(path, events=[{"kind": "read"}, broken])))
            self.assertFalse(retried_after_check(dict(path, events=[dict(broken, fixable=False)])))
        self.assertFalse(
            retried_after_check({"calls": [{"phase": "note"}, {}], "events": [broken]})
        )

    def test_same_repository_is_one_flip(self):
        rows = [
            dict(
                row(task, a, a == "S" if task == "b1" else a == "H"),
                repo="one" if task == "b1" else "two",
            )
            for task in ("b1", "b4", "b5")
            for a in "SH"
        ]
        comp = compare(rows, "S", "H")
        self.assertEqual((comp["net"], comp["equal_repo_mean"], comp["flip"]), (-1, 0.0, 1.0))
        self.assertEqual(comp["omit"], {"one": -2, "two": 1})
        rows = [row(str(i), a, a == "P") for i in range(6) for a in "PF"]
        self.assertEqual(compare(rows, "P", "F")["flip"], 2 / 64)

    def test_exclude_questions_and_unknown_costs(self):
        rows = [row("a", "D", True), row("c", "D", False), row("b", "D", True, False)]
        t = overview(rows)
        self.assertEqual(
            [t[k] for k in ("pass_task", "accepted", "correct_ask", "wrong")], [2, 1, 1, 1]
        )
        self.assertEqual(t["cost"]["per_delivery"]["tokens"], 80)
        rows[1]["cost"] = cost([dict(call(), reply={"error": "http-429"})], [])
        self.assertIsNone(overview(rows)["cost"]["per_delivery"]["tokens"])
        self.assertIsNone(overview([rows[-1]])["cost"]["per_delivery"]["requests"])
        self.assertEqual(overview([])["cost"]["p95_us"], None)

    def test_count_shared_measurement_once(self):
        shared = dict(id="prefix", calls=[call(200, "length")], tools=[dict(cells=4, us=10)])
        group = dict(shared=shared, rows=[dict(id=k, calls=[call()], tools=[]) for k in "HLS"])
        p = physical_cost([group])
        self.assertEqual(
            (p["requests"], p["tokens"], p["cells"], p["elapsed_us"]), (4, 330, 4, 170)
        )
        t = stage_limit_audit([group], [dict(model=MODELS[0])])[0]
        self.assertEqual((t["n"], t["length"], t["all_reasoning"]), (4, 1, 1))
        del shared["calls"][0]["reply"]["reasoning"]
        self.assertEqual(stage_limit_audit([group], [dict(model=MODELS[0])])[0]["all_reasoning"], 0)

    def test_identical_decision_excludes_second_repair(self):
        f, r, p = [row("one", a, a != "P") for a in "FRP"]
        f["note_failed"] = p["note_failed"] = True
        raw = {i["id"]: dict(calls=[call(T // 4, "length"), call()], tools=[]) for i in [f, p]}
        raw[r["id"]] = dict(calls=[call()], tools=[])
        t = explain([f, p, r], raw, {})
        self.assertEqual(t["identical"]["PR"]["different_pass"], 1)
        self.assertEqual(t["prep"]["P"]["recovered"]["additional"]["tokens"], 40)
        self.assertEqual(t["prep"]["F"]["recovered"]["delivered"], 1)
        raw[r["id"]]["calls"].append(call())
        r["retried"] = True
        self.assertEqual(explain([f, p, r], raw, {})["identical"]["PR"]["n"], 0)
        self.assertEqual(mismatch([])["n"], 0)


class TestAuthority(TestCase):
    def test_same_disagreement_opposite_justified_decisions(self):
        sources = {"grid": True, "ledger": False}
        self.assertFalse(decision(True, sources, "grid")["selected"])
        self.assertTrue(decision(True, sources, "ledger")["selected"])
        self.assertFalse(decision(True, sources, None)["selected"])
        self.assertTrue(decision(True, sources, None)["any_source"])
        self.assertTrue(decision(True, sources, None)["disputed"])
        self.assertFalse(decision(UNKNOWN, sources, "ledger")["selected"])
        self.assertTrue(decision(1, sources, "grid")["selected"])

    def test_unknown_values_do_not_authorize_a_veto(self):
        r = report([1, 2], [UNKNOWN, True], {"x": [False, True], "y": [False, UNKNOWN]}, "x")
        self.assertEqual((r["selected"], r["compared"], r["incomplete"]), (0, 1, 2))
        entry = dict(id="one", model=r, fixed=r)
        t = summarize([entry], {"one": {"op": "submit", "expected": "ask", "pass": False}})
        self.assertEqual(t["model_selected"]["ask_required"], 1)
        with self.assertRaises(ValueError):
            summarize([entry], {"one": {"op": "hold"}})

    def test_binding_and_write_once(self):
        item = dict(id="p", task="a", files={"target.js": "x"}, op="submit")
        score = dict(
            item, version=digest(item["files"]), input=digest(item), invalid_files=False, public={}
        )
        bind([item], [score])
        with self.assertRaises(ValueError):
            bind([dict(item, files={})], [score])
        with self.assertRaises(ValueError):
            bind([item, item], [score, score])
        with TemporaryDirectory() as d:
            path = Path(d) / "seal.json"
            publish(path, [score], True)
            other = deepcopy(score)
            other["version"] = "changed"
            with self.assertRaises(ValueError):
                publish(path, [other], True)
            publish(path, [score], False)
