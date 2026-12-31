"""Finite coverage, witness locality and a model-free end-to-end replay on a real vendor."""

import json
from unittest import TestCase

from checks.premise_grid import campaign, catalog, grading
from checks.premises.tasks import obj, pick
from checks.responsibility.campaign import debit
from discovery.record import encode
from premise_agent.search import Search
from premise_finite import Contrast, domain, difference


class FiniteTests(TestCase):
    def test_closed_only(self):
        for spec in (
            obj(a={"type": "integer"}),
            obj(**{"a?": pick(1, 2)}),
            obj(a=pick(1, 1)),
            obj(a=pick([])),
            dict(obj(a=pick(1)), additionalProperties=True),
        ):
            with self.assertRaises(ValueError):
                domain(spec)
        self.assertEqual(len(domain(obj(a=pick(1, True), b=pick("", None)))), 4)
        with self.assertRaises(ValueError):
            domain(obj(a=pick(1, 2)), limit=1)

    def test_no_unknown_inference(self):
        s = grading.classify(
            {"errors": [1, 2, 4], "unknown": [5]}, {"errors": [2, 3, 5], "unknown": [4]}
        )
        self.assertEqual(s, dict(fixed=[1], persistent=[2], introduced=[3], unresolved=[4, 5]))

    def test_all_inputs_available_without_answers(self):
        total = 0
        for k, t in catalog.PORTS.items():
            x = domain(t.spec)
            self.assertEqual(len(t.inputs), 6)
            self.assertTrue(set(map(encode, t.inputs)).issubset(map(encode, x)))
            self.assertEqual(catalog.get(k).points(), t.inputs)
            total += len(x)
        self.assertEqual(total, 1563)

    def test_recheck_stays_near_failed_input(self):
        job = catalog.get("dmp")
        trial = Search(job, job.legacy, "module.exports = x => x.first")
        witness = trial.choose("local", 1)[0]["input"]
        path = Contrast(job, "", "x.first", [witness], witness)
        first = path.choose("local", 3)
        self.assertTrue(all(len(difference(x["input"], witness)) == 1 for x in first))
        second = path.choose("local", 3, first)
        self.assertTrue(all(x["origin"] == "pair" for x in second))
        self.assertEqual(len(set([encode(p["input"]) for p in first + second]) - path.skip), 6)
        with self.assertRaises(ValueError):
            Contrast(job, "", "", [], witness)

    def test_no_hold_inflation(self):
        row = dict(
            review={"fixed": dict(measurements=[], consulted=False, cells=0)},
            paths={"fixed": dict(reason="witness", cells=3)},
            uses={},
            calls=[],
        )
        verdict = grading.score(
            row, {"start": {"errors": [1], "unknown": []}}, [], "fixed", "local"
        )
        self.assertEqual(verdict["state"], "hold")
        self.assertEqual(verdict["saved"], 0)

    def test_real_module_and_attempt_replay(self):
        # Synthetic single fault, for plumbing only. No request is sent.
        t = next(t for t in campaign.schedule() if t.task == "dmp")
        job = catalog.get(t.task)
        clean = """module.exports=x=>{
          const val=v=>v.includes('+')?1:v.includes('-')?-1:0
          return [[val(x.first),x.a],[val(x.second),x.b]]
        }
        """
        draft = clean.replace("return [[", "if (false) return false\nreturn [[")
        x = Search(job, job.legacy, draft).choose("fixed", 1)[0]["input"]
        test = " && ".join("x." + k + "===" + encode(v) for k, v in x.items())
        draft = draft.replace("(false)", "(" + test + ")")

        def serve(key, step, n, q):
            if step == 0:
                plan = {"source": draft}
            elif step == 1:
                plan = {"probes": []}
            else:
                plan = {"source": clean}
            return dict(debit=debit(key, step, n, q, "mock"), us=1, reply=dict(plan=plan))

        r, codes = campaign.study(t, serve, "mock")
        self.assertEqual(r["paths"]["fixed"]["reason"], "eligible")
        self.assertEqual(
            set(r["paths"]["fixed"]["steps"]["follow"]), {"fixed", "local", "cover", "neighborhood"}
        )
        self.assertIn("fixed", codes)
        ref = json.loads(catalog.REFERENCE.read_text("utf8"))[t.task]
        result = grading.grade((t, r, ref))
        self.assertEqual(result["arms"]["fixed.local"]["saved"], 1)
        self.assertEqual(len(result["effects"]["fixed"]["fixed"]), 1)
        self.assertGreater(result["untested"], 0)
        r["calls"][0]["debit"]["request"] = "altered"
        with self.assertRaises(ValueError):
            campaign.replay(t, r)
