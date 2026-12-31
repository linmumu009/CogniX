"""No external calls: a custom input file, the published demo and inert trace rendering."""

from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from checks.premise_page import view
from checks.premises import tasks
from discovery.record import encode
import probe_premises as cli


class LocalTools(TestCase):
    def test_no_authority_means_no_execution(self):
        with patch.object(cli.Bench, "green", side_effect=AssertionError):
            plan = cli.investigate(*cli.inputs(None))
        self.assertEqual(plan["status"], "plan_only")
        self.assertEqual(len(plan["candidates"]), 6)

    def test_real_demo(self):
        result = cli.investigate(*cli.inputs(None), authorized=True)
        self.assertEqual(result["status"], "confirmed")
        p = result["proof"]["repeat"]
        self.assertEqual(p["state"], "different")
        self.assertNotEqual(p["input"]["left"], p["input"]["right"])

    def test_custom_compatibility_job(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "case.json"
            s = tasks.obj(width=tasks.SMALL, height=tasks.SMALL)
            body = {
                "request": "area",
                "schema": s,
                "original": "module.exports=x=>x.width*x.height;",
                "current": "module.exports=x=>x.width*x.width;",
                "calls": [{"input": {"width": i, "height": i}, "output": i**2} for i in range(4)],
            }

            def check_status():
                path.write_text(encode(body), encoding="utf8")
                return cli.investigate(*cli.inputs(path), authorized=True)["status"]

            self.assertEqual(check_status(), "confirmed")
            body["current"] = body["original"]
            self.assertEqual(check_status(), "no_counterexample")
            body["current"] = "module.exports=x=>0"
            self.assertEqual(check_status(), "failed_existing")
            body["schema"]["required"].append("extra")
            with self.assertRaises(ValueError):
                check_status()

    def test_closed_schema(self):
        for bad in (
            {"type": "array", "items": tasks.SMALL, "maxItems": 5000},
            dict(tasks.txt(), pattern="^a"),
            {"type": "number"},
            dict(tasks.SMALL, maximum=1.0),
            tasks.pick([]),
        ):
            with self.assertRaises(ValueError):
                cli.schema_weight(bad)
        self.assertGreater(cli.schema_weight(tasks.seq(tasks.VALUE)), 0)

    def test_inert_strings(self):
        sample = "</script><script>alert(1)</script>&\u2028"
        doc = view.render({"payload": sample})
        self.assertNotIn(sample, doc)
        self.assertNotIn(".innerHTML", doc)
        self.assertIn("\\u003c/script\\u003e", doc)
        self.assertNotIn("@@DATA@@", doc)
        self.assertIn("default-src 'none'", doc)

    def test_exclusive_outcomes(self):
        from checks.premise_review.tally import totals

        examples = [
            dict(action=a, state=s, outside=s)
            for a, s in (("keep", "miss"), ("replace", "good"), ("hold", "hold"))
        ]
        result = totals(examples)
        self.assertEqual([result[k] for k in ("green", "good", "miss", "hold")], [3, 1, 1, 1])
        for k in ("outside", "state"):
            with self.assertRaises(ValueError):
                totals([dict(examples[-1], **{k: "good"})])

    def test_only_known_count_collision_can_be_reconciled(self):
        from checks.premise_review.tally import rebuild

        records = [dict(trial=dict(key="a", origin="live"))]
        details = {"a": dict(arms=dict(fixed=dict(action="hold", state="hold", outside="hold")))}
        legacy = dict(green=1, hold=2, outside_hold=1)
        sealed = dict(all=dict(fixed=legacy), live=dict(fixed=legacy))

        def recalc():
            return rebuild(records, details, sealed, supplement=True)

        self.assertEqual(recalc()["all"]["fixed"]["hold"], 1)
        self.assertEqual(legacy["hold"], 2)
        legacy["green"] = 2
        with self.assertRaises(ValueError):
            recalc()

    def test_feedback_input_controls_and_archive(self):
        task = cli.folded_example("current")
        with patch.object(cli.Bench, "read", side_effect=AssertionError):
            self.assertEqual(cli.reinsert(*task, combine=True)["status"], "plan_only")
            self.assertEqual(cli.reinsert(*cli.inputs(None))["status"], "no_hypothesis")
            for cap in [0, 257, True]:
                with self.assertRaises(ValueError):
                    cli.reinsert(*task, limit=cap)
            with self.assertRaises(ValueError):
                cli.reinsert(*task, previous=task[-1])
        observed = cli.reinsert(*task, authorized=True)
        archive = view.extra()
        self.assertEqual(observed["proof"]["repeat"], archive["probe"])
        self.assertEqual(observed["index"] + 1, archive["ranks"][0])
        self.assertEqual(observed["available"], 36)

    def test_paired_replay_requires_extended_budget(self):
        current = cli.folded_example("current")[-1]
        nested = cli.folded_example("constant")

        def attempt(n):
            return cli.reinsert(*nested, previous=current, combine=True, authorized=True, limit=n)

        first = attempt(6)
        self.assertNotEqual(first["status"], "introduced")
        self.assertEqual(len(first["measurements"]), 6)
        record = view.extra()
        found = attempt(record["discovery"][0])
        self.assertEqual(found["status"], "introduced")
        self.assertEqual(found["index"] + 1, len(found["measurements"]))
        self.assertEqual(found["change"], record["witness"])
        self.assertEqual(found["available"], record["sizes"]["both"])

    def test_no_upgrade_on_unstable_confirmation(self):
        task = cli.folded_example("current")
        with patch.object(cli.Bench, "certify", return_value=None):
            r = cli.reinsert(*task, authorized=True)
        self.assertEqual(r["status"], "undetermined")
        self.assertEqual(r["unresolved"], [5])
        self.assertNotIn("proof", r)
