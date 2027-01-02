"""A model-free set of paired controls, fault injection and grant invalidation."""
from copy import deepcopy
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from crossover.ledger import Ledger
from discovery.record import digest, encode
from actiontrial.evidence import canonical
from .design import MODELS, CAP, T, bank, schedule, uid, prior, ceiling, settings
from .observations import comparable, mismatches, visible, measure
from .loop import Trial, replay
from .preflight import synthetic


def example(task, commands):
    case = bank("b")[task]
    g = deepcopy(next(p for p in schedule() if p["mode"] == "alt"))
    g.update(task=task, order=list("SKA"))
    gate = dict(decision={g["model"]: dict(none=True, alternate="none")})
    requests = []

    def fake(ident, turn, q):
        if len(requests) < len(commands):
            data = commands[len(requests)]
        else:
            data = dict(action="keep", content="")
            if "inputs" in q["schema"]["properties"]:
                data["inputs"] = []
        requests.append(q)
        reply = synthetic(g["model"], data, "none")
        if "_override" in data:
            reply = data["_override"]
        return dict(request=digest(q), reply=reply, us=2)

    r = Trial(g, case, gate, fake, {}).run()
    return r, requests, g, case, gate


def inputs(*values):
    return dict(inputs=[encode(x) for x in values])


def rows(record):
    return {v["arm"]: v for v in record["rows"]}


def ask_b3():
    return inputs({"sample": 65509.5}, {"sample": 4607.5}, {"sample": 12351.5})


class ReviewTests(unittest.TestCase):
    def test_equal_context_different_evidence(self):
        r, qs, g, c, gate = example("b3", [ask_b3()])
        self.assertEqual(r["base"]["used"], 2)
        view = rows(r)
        self.assertEqual([view[k]["shown"] for k in "PSKA"], [0, 0, 2, 3])
        self.assertEqual([q["limit"] for q in qs], [2048, 8032, 7872, 7872, 7872])
        self.assertEqual(len(mismatches(r["measure"])), 2)
        for arm in "SKA":
            q = qs[view[arm]["call"]]
            payload = encode(visible(r["measure"], arm))
            self.assertNotIn("reference", q["text"].split("Optional measurements")[1])
            self.assertEqual(q["text"].replace("\n" + payload + "\n", "\n[]\n"), qs[2]["text"])
            self.assertEqual(q["schema"], qs[2]["schema"])
        replay(g, c, gate, r, {})
        tampered = deepcopy(r)
        tampered["measure"]["points"][0]["draft"] = "tampered"
        with self.assertRaises(ValueError):
            replay(g, c, gate, tampered, {})
        tampered = deepcopy(r)
        tampered["calls"][3]["request"] = r["calls"][2]["request"]
        with self.assertRaises(ValueError):
            replay(g, c, gate, tampered, {})

    def test_known_only_and_control_share_when_no_observed_difference(self):
        r, qs, *_ = example("b4", [inputs({"glyph": "a"}, {"glyph": "a"})])
        self.assertEqual(len(r["measure"]["points"]), 1)
        self.assertEqual(len(qs), 4)
        self.assertEqual(rows(r)["K"]["shared"], "S")
        self.assertFalse(mismatches(r["measure"]))

    def test_unassigned_does_not_acquire_a_veto(self):
        r, qs, *_ = example("b6", [inputs({"labels": ["abc", "xyz"]})])
        self.assertEqual(r["measure"]["state"], "unspecified")
        self.assertEqual(len(qs), 3)
        self.assertEqual({v["shown"] for v in r["rows"]}, {0})

    def test_invalid_and_empty_measurements(self):
        r, qs, *_ = example("b4", [inputs(None, True, {"glyph": "xy"})])
        self.assertEqual(len(qs), 3)
        self.assertEqual(r["measure"]["state"], "unobserved")
        self.assertTrue(all("readings" not in p for p in r["base"]["events"][0]["receipts"]))
        r, qs, *_ = example("b4", [inputs({"glyph": ""})])
        self.assertEqual(len(r["measure"]["points"]), 1)
        self.assertIs(r["measure"]["points"][0]["draft"], False)
        self.assertNotEqual(canonical(0), canonical(False))
        self.assertNotEqual(canonical(None), canonical(""))

    def test_changed_source_goal_version_and_unresolved(self):
        r, qs, g, c, _ = example("b3", [ask_b3()])
        events = r["base"]["events"]
        for revised in [
            replace(c, source="inspector"),
            replace(c, public={**c.public, "goal": "other"}),
            replace(c, tools={**c.tools, "inspector": "return null;"}),
        ]:
            self.assertEqual(comparable(revised, events), ([], "stale"))
        self.assertEqual(comparable(replace(c, source=None), events), ([], "unspecified"))
        self.assertEqual(comparable(replace(c, source="revoked"), events), ([], "revoked"))
        files = c.public["files"]
        self.assertEqual(measure(c, events, files, "stale")["state"], "stale")

        def fail(f, queries):
            return [{"error": "limit"} for _ in queries]

        m = measure(c, events, files, digest(files), runner=fail)
        self.assertFalse(mismatches(m))
        self.assertEqual([p["status"] for p in m["points"]], ["unknown"] * 3)
        self.assertEqual(visible(m, "A"), [])
        other = deepcopy(events[0])
        other["receipts"][0]["readings"][c.source]["result"] = True
        self.assertEqual(comparable(c, events + [other]), ([], "contradiction"))

    def test_review_keeps_draft_and_rejects_bad_edit(self):
        c = bank("b")["b3"]
        code = c.public["files"]["target.js"] + "\n// draft\n"
        r, qs, *_ = example(
            "b3",
            [
                ask_b3(),
                dict(action="submit", content=code, inputs=[]),
                dict(action="submit", content="module.exports=null;"),
            ],
        )
        view = rows(r)
        self.assertEqual(view["P"]["files"]["target.js"], code)
        self.assertEqual(view["S"]["op"], "hold")
        self.assertFalse(view["S"]["files"])
        self.assertEqual(view["A"]["files"], view["P"]["files"])
        self.assertEqual(view["K"]["files"], view["P"]["files"])

    def test_last_decision_or_hold(self):
        r, qs, *_ = example("b3", [ask_b3(), dict(action="probe", content="", **ask_b3())])
        self.assertEqual(r["base"]["used"], 3)
        self.assertEqual(len(qs), 6)
        self.assertEqual(len(r["measure"]["points"]), 3)
        r, qs, *_ = example(
            "b6", [inputs({"labels": []}), dict(action="ask", content="Which client?", inputs=[])]
        )
        self.assertEqual(len(qs), 2)
        self.assertEqual({v["op"] for v in r["rows"]}, {"ask"})
        self.assertEqual(r["ineligible"], "no_draft")

    def test_no_token_no_review_and_no_automatic_resend(self):
        # A successful public draft using the whole remaining budget is retained.
        m = next(g for g in schedule() if g["mode"] == "alt")["model"]
        full = dict(
            _override=dict(
                reported=m,
                output=8032,
                input=12,
                tokens=8044,
                reasoning=0,
                items=0,
                data=dict(action="keep", content="", inputs=[]),
            )
        )
        r, qs, *_ = example("b3", [ask_b3(), full])
        self.assertEqual(r["ineligible"], "no_budget")
        self.assertEqual(len(qs), 2)
        self.assertTrue(all(v["op"] == "submit" for v in r["rows"]))
        r, qs, *_ = example("b3", [dict(_override={"error": "timeout"})])
        self.assertEqual(r["base"]["why"], "timeout")
        self.assertEqual(len(qs), 1)

    def test_history_uses_only_actual_paid_sequence(self):
        old = prior()
        self.assertEqual((len(old), sum(len(s["paths"]) for s in old.values())), (42, 60))
        self.assertEqual(sum(s["used"] == 2 for s in old.values()), 16)
        self.assertEqual(sum(ceiling(g) for g in schedule()), CAP)

    def test_debit_survives_a_lost_reply(self):
        def fail(*args):
            raise OSError("simulated interruption")

        with TemporaryDirectory() as d:
            root = Path(d)
            book = Ledger(root, "fake", {MODELS[0]: "test"}, 1, transport=fail)
            with self.assertRaises(OSError):
                book.ask(dict(id=uid("interrupted"), model=MODELS[0]), 0, {})
            self.assertEqual(book.count, 1)
            with self.assertRaises(ValueError):
                Ledger(root, "fake", book.routes, 1, transport=fail)

    def test_no_inference_from_a_missing_effort_counter(self):
        cal = schedule()[:18]
        records = [
            dict(
                id=g["id"],
                base={"op": "submit"},
                calls=[dict(reply=synthetic(g["model"], {}, g["mode"]))],
            )
            for g in cal
        ]
        gate = settings(cal, records)
        self.assertTrue(all(x["alternate"] == "none" for x in gate["decision"].values()))
        affected = next(i for i, g in enumerate(cal) if g["mode"] == "none")
        del records[affected]["calls"][0]["reply"]["reasoning"]
        self.assertEqual(
            settings(cal, records)["decision"][cal[affected]["model"]]["alternate"], "low"
        )
