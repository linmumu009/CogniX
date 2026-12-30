"""Invariant, selection, protocol, and live-VM tests for review after green acceptance."""

from __future__ import annotations
from collections import Counter
from copy import deepcopy
import unittest

from checks.responsibility.campaign import schedule, play, debit
from checks.responsibility.corpus import get, ALL
from checks.responsibility.grading import replay, paired_signs, tally
from checks.responsibility.ledger import check_call
from checks.responsibility.variants import paired
from engineering.runner import ROOT
from responsibility.agent import Agent, ARMS, materialize
from responsibility.lab import Change, Lab, valid, verdict
from responsibility.localize import hunks, mix
from responsibility.proposals import design

BEFORE = {"value.js": "exports.count=xs=>xs.length;\nexports.other=9;\n"}
BROKEN = {
    "value.js": "exports.count=xs=>new Set(xs).size;\nexports.other=9;\nexports.title='Count';\n"
}
OK = {"value.js": "exports.count=xs=>xs.length;\nexports.other=9;\nexports.title='Count';\n"}
V = Change(
    "Add title 'Count'. Preserve duplicate elements in count.",
    BEFORE,
    BROKEN,
    {"title": "return load('value.js').title==='Count';"},
)
P = {
    "duty": "Preserve multiplicity",
    "anchor": "duplicate elements",
    "kind": "legacy",
    "body": "return load('value.js').count(stress?[0,0]:[0]);",
}
PLAN = {"recommend": "repair", "reason": "verify multiplicity", "experiments": [P]}
HAS_VM = (ROOT / "node_modules/quickjs-emscripten").is_dir()


def answer(*values):
    return [{"value": v} for v in values]


class Contract(unittest.TestCase):
    def test_contrast_requires_control_and_observation(self):
        self.assertEqual(verdict("legacy", answer(1, 1, 2, 1)), "different")
        self.assertEqual(verdict("legacy", answer(1, 2, 2, 1)), "control_failed")
        self.assertEqual(verdict("legacy", answer(1, 1, 2, 2)), "clear")
        self.assertEqual(verdict("legacy", answer(1, 1, 2) + [{"error": "exception"}]), "invalid")
        self.assertEqual(verdict("contract", answer(True, True, True, 0)), "invalid")
        self.assertEqual(verdict("contract", answer(False, True, False, False)), "different")
        self.assertEqual(verdict("contract", answer(False, False, True, False)), "control_failed")

    def test_quote_and_scope_checks(self):
        self.assertEqual(valid(V, P), "")
        self.assertEqual(valid(V, {**P, "anchor": "fabricated proof"}), "no_anchor")
        self.assertEqual(valid(V, {**P, "anchor": "xs.length", "kind": "contract"}), "no_anchor")
        self.assertEqual(
            valid(V, {**P, "body": "return load('other.js').count(stress)"}), "no_scoped_call"
        )
        self.assertEqual(
            valid(V, {**P, "body": "return load('value.js').count.toString(stress)"}),
            "introspection",
        )
        self.assertEqual(
            valid(V, {**P, "body": "return load('value.js').count([3,4]);"}), "no_contrast"
        )
        with self.assertRaises(ValueError):
            materialize({"../value.js": "bad"}, {"../value.js": "bad"})
        with self.assertRaises(ValueError):
            V.replace({"tests.js": "pass"})

    def test_no_credit_for_instability_duplicates_or_bad_shape(self):
        events = iter([answer(1, 1, 2, 1), answer(1, 1, 2, 2)])
        lab = Lab(observe=lambda c, jobs: next(events))
        out = lab.study(V, [P, P, {}])
        self.assertEqual([v["status"] for v in out], ["unstable", "duplicate", "shape"])
        self.assertEqual(lab.cost["cells"], 8)
        with self.assertRaises(ValueError):
            lab.study(V, [P] * 4)

    def test_first_judgement_cannot_veto(self):
        calls = []

        def ask(action, q):
            calls.append(action)
            return PLAN

        lab = Lab(
            tests=lambda f, t: dict.fromkeys(t, "pass"),
            observe=lambda c, jobs: answer(1, 1, 2, 2) if jobs else [],
        )
        log, files = Agent(V, "discover", ask, lab).run()
        self.assertEqual(calls, ["design", "refine"])
        self.assertEqual(log["outcome"], "keep")
        self.assertEqual(files, BROKEN)

    def test_changed_binding_and_repeat_forbidden(self):
        c = deepcopy(V)
        a = Agent(c, "public", None, Lab(tests=lambda f, t: dict.fromkeys(t, "pass")))
        a.run()
        with self.assertRaises(ValueError):
            a.run()
        b = Agent(c, "public", None, Lab())
        c.public.clear()
        with self.assertRaises(ValueError):
            b.run()
        with self.assertRaises(ValueError):
            Agent(V, "discover", None, Lab(), fixed={"leak": "return true"})

    def test_schedule_clusters(self):
        s = schedule()
        self.assertEqual(len(s), 146)
        self.assertEqual(len(set(t.key for t in s)), len(s))
        self.assertEqual(Counter(t.panel for t in s), {"paired": 96, "historical": 18, "fresh": 32})
        self.assertEqual(sum(t.early for t in s), 73)
        for name in ALL:
            rows = [r for r in s if r.name == name and r.start != "sample"]
            self.assertEqual(Counter(r.start for r in rows), {"fault": 3, "control": 3})
        self.assertEqual(schedule(), s)

    def test_no_sibling_or_label_in_request(self):
        t = get("marks")
        text = design(t.change(paired("marks", True)))["input"][0]["content"]
        self.assertNotIn("paired", text)
        self.assertNotIn("Array(20000)", text)
        self.assertNotIn("Array(401)", text)
        self.assertIn(t.request, text)
        self.assertIn("load('whiteboard.cjs')", text)
        self.assertNotIn("unseen", text)

    def test_physical_accounting(self):
        with self.assertRaises(ValueError):
            check_call(
                {
                    "us": 0,
                    "reply": {"total_tokens": 9, "input_tokens": 4, "output_tokens": 3, "plan": {}},
                }
            )
        with self.assertRaises(ValueError):
            check_call({"us": 0, "reply": {"plan": {}, "error": "timeout"}})
        check_call({"us": 0, "reply": {"error": "timeout"}})

    def test_clustered_test(self):
        def row(k, x):
            return {"name": k, "arms": {"discover": {"clean": x}, "fixed": {"clean": 1 - x}}}

        rows = [row("a", 1)] * 30
        self.assertEqual(paired_signs(rows, "fixed")["two_sided"], 1)
        self.assertEqual(paired_signs([row(k, 1) for k in "abcdef"], "fixed")["two_sided"], 0.03125)
        self.assertEqual(paired_signs([row("a", 1), row("a", 0)], "fixed")["delta"], 0)

    def test_holds_and_faulty_deliveries_have_no_credit(self):
        r = {
            "arms": {
                "fixed": {
                    "outcome": "hold",
                    "alert": True,
                    "final": "a",
                    "investigations": [],
                    "measurements": {},
                }
            },
            "initial": "a",
            "calls": [],
            "times": {"fixed": 0},
        }
        clean = {"pass": True, "hidden": {}, "fixed": {}}
        g = {"initial": clean, "fixed": clean}
        stats = tally(r, g, "fixed")
        self.assertEqual(
            [stats[k] for k in ("clean", "held_good", "false", "escape", "lost")], [0, 1, 1, 0, 1]
        )
        r["arms"]["fixed"].update(outcome="model", final="b")
        g["fixed"] = {"pass": False, "hidden": {"x": "mismatch"}, "fixed": {}}
        stats = tally(r, g, "fixed")
        self.assertEqual(
            [stats[k] for k in ("clean", "false", "lost", "damaged", "new_failure")],
            [0, 1, 1, 1, 1],
        )

    def test_hunks_and_reassembly(self):
        parts = hunks(BEFORE, BROKEN)
        self.assertEqual(len(parts), 2)
        self.assertEqual(mix(V, parts, "01"), OK)
        self.assertEqual(mix(V, parts, "00"), BEFORE)
        self.assertEqual(mix(V, parts, "11"), BROKEN)
        with self.assertRaises(ValueError):
            mix(V, parts, "1x")


@unittest.skipUnless(HAS_VM, "npm ci --prefix engineering required for VM checks")
class Execution(unittest.TestCase):
    def test_empty_instrument_cannot_see_host(self):
        def observe(body):
            return {**P, "body": "const n=load('value.js').count([stress]);" + body}

        results = Lab().study(
            V,
            [
                observe("return typeof document+'|'+typeof global+'|'+typeof window;"),
                observe("return load('node:fs').readFileSync('/');"),
                observe("if (stress) throw Error(); return 4;"),
            ],
        )
        self.assertEqual(
            results[0]["observations"], answer(*(["undefined|undefined|undefined"] * 4))
        )
        self.assertEqual([x["status"] for x in results], ["clear", "no_scoped_call", "invalid"])
        self.assertEqual(results[2]["observations"][2], {"error": "exception"})

    def test_experiment_overrules_keep_and_prioritizes_hunk(self):
        calls = []

        def ask(kind, q):
            calls.append(kind)
            return {**PLAN, "recommend": "keep"}

        log, files = Agent(V, "discover", ask, Lab()).run()
        self.assertEqual(calls, ["design"])
        self.assertEqual(files, OK)
        self.assertEqual(log["outcome"], "revert")
        self.assertEqual(log["localization"]["priority"], 0)
        self.assertEqual(len(log["localization"]["steps"]), 1)
        self.assertEqual(log["attempts"][0]["again"][0]["status"], "clear")

    def test_repair_not_allowed_to_trade_the_public_check(self):
        c = V.replace(
            {"value.js": "exports={};module.exports={count:x=>new Set(x).size,title:'Count'};\n"}
        )
        log, files = Agent(
            c,
            "discover",
            lambda op, q: PLAN
            if op == "design"
            else {"edits": [{"file": 1, "from": 1, "to": 1, "text": BEFORE["value.js"]}]},
            Lab(),
        ).run()
        self.assertEqual(log["outcome"], "hold")
        self.assertEqual(files, c.current)
        self.assertEqual(log["attempts"][-1]["public"]["title"], "mismatch")

    def test_repair_retains_previous_experimental_commitment(self):
        base = {"value.js": "exports.count=xs=>xs.length;exports.echo=x=>x;\n"}
        broken = {
            "value.js": "exports.count=xs=>new Set(xs).size;exports.echo=x=>x;exports.title='Count';\n"
        }
        c = Change(V.request, base, broken, V.public)
        keep = {
            **P,
            "duty": "Keep the echo",
            "anchor": "exports.echo",
            "body": "return load('value.js').echo(stress?2:0);",
        }
        bad = "exports.title='Count';exports.count=xs=>xs.length;exports.echo=()=>0;"
        log, files = Agent(
            c,
            "discover",
            lambda op, q: {**PLAN, "experiments": [P, keep]}
            if op == "design"
            else {"edits": [{"file": 1, "from": 1, "to": 1, "text": bad}]},
            Lab(),
        ).run()
        self.assertEqual(log["outcome"], "hold")
        self.assertEqual(files, broken)
        self.assertEqual([x["status"] for x in log["attempts"][-1]["again"]], ["clear", "witness"])

    def test_green_entry_and_direct_reference(self):
        with self.assertRaisesRegex(ValueError, "not green"):
            Agent(V.replace({"value.js": "module.exports={}"}), "public", None, Lab()).run()
        log, files = Agent(V, "reading", lambda op, q: {}, Lab(), reading=PLAN).run()
        self.assertEqual(log["outcome"], "hold")
        self.assertEqual(files, V.current)

    def test_full_block_and_tamper(self):
        t = schedule()[0]

        def ask(k, i, j, q):
            return {
                "debit": debit(k, i, j, q, "lock"),
                "us": 40,
                "reply": {"plan": {"recommend": "keep", "reason": "ok", "experiments": []}},
            }

        row, files = play(t, ask, "lock")
        self.assertEqual(set(row["arms"]), set(ARMS))
        self.assertEqual(len({r["initial"] for r in row["arms"].values()}), 1)
        self.assertEqual(len(row["calls"]), 1)
        self.assertEqual(replay(t, row), files)
        row["calls"][0]["debit"]["context"] = "tamper"
        with self.assertRaises(ValueError):
            replay(t, row)

    def test_failed_generated_patch_is_not_replaced(self):
        t = next(x for x in schedule() if x.panel == "fresh")

        def ask(k, i, j, q):
            return {"debit": debit(k, i, j, q, "lock"), "us": 1, "reply": {"plan": {"edits": []}}}

        row, files = play(t, ask, "lock")
        self.assertIn("not_admitted", row)
        self.assertFalse(row["arms"])
        self.assertFalse(files)
        self.assertEqual(len(row["calls"]), 1)


if __name__ == "__main__":
    unittest.main()
