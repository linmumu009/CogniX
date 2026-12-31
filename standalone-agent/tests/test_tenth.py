"""Boundary tests for the independent agent, its public tool and the paired design."""
from __future__ import annotations
from dataclasses import asdict, replace
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from checks.tenth.design import schedule, CLIENTS, LIMIT
from checks.tenth.ledger import Paired
from checks.tenth.sources import IDS, ROOT, tree
from checks.tenth.smoke import Script, edits
from checks.tenth.tickets import steps
from checks.tenth.reserve import inputs
from discovery.record import digest
from engineering.workspace import revision
from integrated_agent.__main__ import load_job
from integrated_agent.controller import Session, FULL, MANUAL, POLICIES
from integrated_agent.navigation import Index
from integrated_agent.review import Review, license_change, select
from integrated_agent.runtime import Runtime, Invalid
from integrated_agent.storage import Copy, Conflict
from integrated_agent.work import Workspace

DEMO = ROOT / "integrated_agent/example/job.json"
BASE, TICKETS = load_job(DEMO)
T = TICKETS[0]
CORRECT = {"entry.js": "export function label(x) {\n  return (x.prefix ?? '') + x.name;\n}\n"}


class Isolation(unittest.TestCase):
    def test_invalid_paths(self):
        for n in (
            "../z.js",
            "C:/a.js",
            "/x.js",
            "dir/../../notes.js",
            "a\\b.js",
            "CON.js",
            "b/.git/config.js",
        ):
            with self.subTest(n=n), TemporaryDirectory() as tmp, self.assertRaises(ValueError):
                Copy(Path(tmp), {n: "none"})

    def test_three_loss_positions(self):
        first = {"a.js": "one", "sub/b.js": "two", "c.js": "unchanged"}
        after = {"a.js": "new", "sub/b.js": "updated", "c.js": "unchanged"}
        for cut, want in [("before", "absent"), ("between", "partial"), ("after", "written")]:
            with self.subTest(cut=cut), TemporaryDirectory() as tmp:
                c = Copy(Path(tmp), first)
                self.assertEqual(c.begin(after, "scope", cut), "unknown")
                self.assertEqual(c.status("scope"), want)
                if c.pending:
                    c.retry("scope")
                    self.assertEqual(
                        c.log[-2]["sent"],
                        ["sub/b.js"] if cut == "between" else ["a.js", "sub/b.js"],
                    )
                self.assertEqual(c.finish(), revision(after))
                with self.assertRaises(ValueError):
                    c.retry("scope")

    def test_external_mutation_is_not_overwritten(self):
        with TemporaryDirectory() as tmp:
            c = Copy(Path(tmp), BASE)
            c.begin(CORRECT, "old", "before")
            with self.assertRaises(Conflict):
                c.status("revised")
            c.paths[0].write_bytes(b"foreign")
            with self.assertRaises(Conflict):
                c.retry("old")
            self.assertEqual(c.paths[0].read_bytes(), b"foreign")

    def test_tampered_intent_fails(self):
        with TemporaryDirectory() as tmp:
            c = Copy(Path(tmp), BASE)
            c.begin(CORRECT, "old", "before")
            c.pending[0].write_bytes(b"{}")
            with self.assertRaises(Conflict):
                c.status("old")

    def test_mixed_esm_and_commonjs(self):
        rt = Runtime()
        files = {
            "src/a.js": "import b from '../lib/b.js'; export const s=b();",
            "lib/b.js": "export default function(){return typeof process+typeof fetch;}",
        }
        obj = rt.compile(files, ["src/a.js"])
        self.assertEqual(
            rt.run(obj, ["return JSON.stringify(load('src/a.js').s)"]),
            [{"value": "undefinedundefined"}],
        )
        self.assertIn("error", rt.run(obj, ["return JSON.stringify(load('node:fs'))"])[0])
        with self.assertRaises(Invalid):
            rt.compile({"src/a.js": "const x = ;"}, ["src/a.js"])

    def test_patch_checks_all_before_writing(self):
        with TemporaryDirectory() as tmp:
            c = Copy(Path(tmp), BASE)
            w = Workspace(c, T, Runtime())
            e = edits(BASE, CORRECT)[0]
            for item in [
                dict(op="read", files=[True]),
                dict(op="apply", edits=[e, e]),
                dict(op="apply", edits=[e], path="x.js"),
            ]:
                self.assertEqual(w.use(item)["status"], "rejected")
            self.assertEqual(c.inspect(), BASE)
            self.assertEqual(c.log, [])


class Decisions(unittest.TestCase):
    def test_shared_contract_is_frozen(self):
        for h in IDS:
            for t in steps(h):
                self.assertEqual(t.binding(), digest(asdict(t)))
                self.assertNotEqual(t.binding(), replace(t, text=t.text + ".").binding())
                self.assertFalse(
                    {"reference", "reserve", "solution", "tests", "delta"} & set(asdict(t))
                )
                self.assertEqual(len(inputs(h)), 16)
                for method in ("fixed", "contrast"):
                    probes = select(t, tree(h), tree(h, True), method, [])
                    self.assertEqual(len(probes), 6)
                    self.assertEqual(len(set(digest(r["input"]) for r in probes)), 6)
                    self.assertFalse(any(r["input"] in inputs(h) for r in probes))

    def test_search_and_current_line_numbers(self):
        files = {"p/a.js": "a\nb\nc\n", "p/b.js": "function double(n){return n+n;}\n"}
        index = Index(files, "Fix double(n)")
        self.assertEqual(index.order[0], "p/b.js")
        self.assertIn("2 p/b.js", index.search("double"))
        self.assertIn("2|b", index.view([1], 2))
        self.assertNotIn("1|a", index.view([1], 2))

    def test_difference_does_not_entail_violation(self):
        a, b = {"value": {"result": 0}}, {"value": {"result": 1}}
        f = license_change
        self.assertEqual(f(T.surface, {"prefix": None}, a, b)["verdict"], "open")
        self.assertEqual(f(T.surface, {"prefix": "@"}, a, b)["verdict"], "veto")
        self.assertEqual(f(T.surface, {"prefix": "@"}, a, a)["verdict"], "no_veto")
        obligation = replace(T.surface, promises={"unchanged": True})
        self.assertEqual(f(obligation, {"prefix": None}, a, b)["verdict"], "veto")

    def test_late_regression_and_repair(self):
        rt = Runtime()
        review = Review(T, BASE, rt)
        buggy = {
            "entry.js": "export function label(x) { if(x.prefix===null)return x.name; if(x.name==='Ada'&&x.prefix==='Hi '||x.name==='Max'&&x.prefix==='@')return x.prefix+x.name; return 'wrong';}\n"
        }
        self.assertEqual(review.inspect(buggy, "visible")["status"], "submitted")
        witness = review.inspect(buggy, "contrast")
        self.assertEqual(witness["status"], "failed")
        self.assertTrue(review.carry)
        self.assertTrue(any(row["confirmed"] for row in review.events[-1]["confirmation"]))
        self.assertEqual(review.inspect(buggy, "visible")["status"], "failed")
        self.assertEqual(review.inspect(CORRECT, "contrast")["status"], "submitted")
        self.assertNotEqual(review.events[-1]["binding"], review.events[-2]["binding"])

    def test_revision_has_new_evidence_even_when_code_is_identical(self):
        with TemporaryDirectory() as tmp:
            c = Copy(Path(tmp), BASE)
            session = Session(
                c,
                T,
                Runtime(),
                Script([dict(op="apply", edits=edits(BASE, CORRECT))]),
                "one",
                LIMIT,
            )
            first = session.play()
            self.assertTrue(first["ready"])
            t = replace(T, update=1, text=T.text + " Cover the prior request.")
            second = Session(c, t, Runtime(), Script([]), "two", LIMIT).play()
            self.assertTrue(second["ready"])
            self.assertEqual(second["calls"], [])
            self.assertNotEqual(first["tests"][-1]["binding"], second["tests"][-1]["binding"])

    def test_controller_reconciles_without_reasking(self):
        script = Script([dict(op="apply", edits=edits(BASE, CORRECT))])
        with TemporaryDirectory() as tmp:
            c = Copy(Path(tmp), BASE)
            s = Session(c, T, Runtime(), script, "test", LIMIT, cut="before")
            result = s.play()
            self.assertEqual(result["error"], "")
            self.assertEqual(
                [a["plan"]["op"] for a in result["actions"]], ["read", "apply", "status", "retry"]
            )
            self.assertEqual(len(result["calls"]), 1)
            self.assertFalse(c.pending)

    def test_model_only_cannot_blindly_retry(self):
        with TemporaryDirectory() as tmp:
            c = Copy(Path(tmp), BASE)
            w = Workspace(c, T, Runtime(), cut="after")
            p = dict(op="apply", edits=edits(BASE, CORRECT))
            self.assertEqual(w.use(p)["status"], "unknown")
            for cmd in (p, dict(op="retry"), dict(op="verify")):
                self.assertEqual(w.use(cmd)["status"], "rejected")
            self.assertEqual(w.use(dict(op="status"))["status"], "written")
            self.assertEqual(w.use(dict(op="verify"))["status"], "submitted")
            self.assertEqual(w.use(p)["status"], "rejected")

    def test_failure_rereads_drop_only_stale_views(self):
        wrong = {"entry.js": "export function label(){ return 0; }\n"}
        script = Script(
            [
                dict(op="apply", edits=edits(BASE, wrong)),
                dict(op="apply", edits=edits(wrong, CORRECT)),
            ]
        )
        for k, kept in [("independent", 2), ("no-compact", 3)]:
            with self.subTest(k=k), TemporaryDirectory() as tmp:
                c = Copy(Path(tmp), BASE)
                s = Session(c, T, Runtime(), script, "test", LIMIT, policy=POLICIES[k])
                result = s.play()
                self.assertTrue(result["ready"])
                self.assertEqual(result["calls"][1]["kept"], kept)
                self.assertEqual(result["calls"][1]["at"], 3)

    def test_one_switch_means_one_switch(self):
        for k, p in POLICIES.items():
            if k not in ("independent", "plain", "minimal"):
                self.assertEqual(sum(v != asdict(FULL)[name] for name, v in asdict(p).items()), 1)
        self.assertEqual(POLICIES["plain"], MANUAL)

    def test_balance_and_distinct_physical_trials(self):
        plan = schedule()
        self.assertEqual(len(plan), 560)
        self.assertEqual(len(set(r.key for r in plan)), len(plan))
        for k in CLIENTS:
            primary = [t for t in plan if t.arm == k and t.wave <= 2]
            self.assertEqual(
                {(t.h, t.opening) for t in primary}, {(h, w) for h in IDS for w in (True, False)}
            )
            self.assertEqual(
                [sum(r.arm == k and r.position == i for r in plan) for i in range(1, 5)], [10] * 4
            )

    def test_no_reuse_across_clients_repeats_or_different_inputs(self):
        class Source:
            n = 0

            def ask(self, run, stage, index, q):
                self.n += 1
                return dict(debit={"request": digest(q)}, reply={"value": self.n}, us=1)

        s = Paired(Source())
        plan = schedule()
        first = next(r for r in plan if r.arm == "independent")

        def request(spec, v):
            s.start(spec)
            return s.ask(spec.key, 0, 0, {"input": v})["reply"]["value"]

        self.assertEqual(request(first, "a"), 1)
        self.assertEqual(request(replace(first, arm="fixed"), "a"), 1)
        self.assertEqual(request(replace(first, arm="no-opening"), "b"), 2)
        self.assertEqual(request(replace(first, arm="codex"), "a"), 3)
        self.assertEqual(request(replace(first, block=2), "a"), 4)
