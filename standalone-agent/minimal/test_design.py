"""Behavior, authority, evidence provenance and challenge scorer regressions. No network."""
from dataclasses import replace
from itertools import combinations, product
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
import json

from .atomic import BASE, CANDIDATE, INITIAL, OTHER, attempt, count
from .core import Budget, Intent, Preparation, Sample, Step, assess, entry, observe
from .exercise import HERE, matches, run as scenarios, scenario
from .loop import Reply, Unobserved, run
from .recovery import Status, binding, diagnose, reconcile
from .store import Copy


def read_total(t, files, ops):
    return [observe(t, files, op, str(sum(map(int, files.values())))) for op in ops]


class TestLoop(TestCase):
    def start(self, **changes):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        return Copy.start(Path(folder.name) / "state", replace(BASE, **changes), INITIAL)

    def test_one_call_conditional_release(self):
        db = self.start()
        frames = []

        def direct(frame):
            frames.append(frame)
            return Reply("submit", CANDIDATE)

        result = run(db, direct, read_total, Budget(2, 12288))
        self.assertEqual([f.action for f in frames], ["work"])
        self.assertEqual([s.action for s in result.log], ["work", "measure", "commit", "done"])
        self.assertEqual(
            (result.remaining, db.read()[1], count(db)), (Budget(1, 6144), CANDIDATE, 1)
        )

    def test_failed_draft_then_repair(self):
        db = self.start()

        def propose(frame):
            if not frame.feedback:
                return Reply("submit", INITIAL)
            self.assertEqual(frame.feedback, Step("model", "counterexample", ("sum", "10", "3")))
            self.assertEqual(db.read()[1], INITIAL)
            return Reply("submit", CANDIDATE)

        result = run(db, propose, read_total, Budget(2, 12288))
        self.assertEqual((result.last.action, db.read()[1], count(db)), ("done", CANDIDATE, 1))

    def test_probe_does_not_publish(self):
        db = self.start()
        r = run(db, lambda f: Reply("probe", CANDIDATE), read_total, Budget(2, 12288))
        self.assertEqual(r.last, Step("model", "probe_passed"))
        self.assertEqual(r.remaining, Budget(1, 6144))
        self.assertEqual((count(db), db.read()[1]), (0, INITIAL))

    def test_only_a_later_submit_can_release_a_probe(self):
        db = self.start(rights=BASE.rights | {"explore"})

        def propose(f):
            if f.feedback:
                self.assertEqual(count(db), 0)
                return Reply("submit", f.files)
            return Reply("probe", CANDIDATE)

        r = run(db, propose, read_total, Budget(2, 12288))
        self.assertEqual((r.last.action, count(db), r.remaining.requests), ("done", 1, 0))

    def test_subject_changes_in_flight(self):
        for phase in ("ask", "measurement"):
            db = self.start()

            def model(f):
                if phase == "ask":
                    db.revise(rights=frozenset({"verify"}))
                return Reply("submit", CANDIDATE)

            def verify(*args):
                if phase == "ask":
                    self.fail("stale tool dispatch")
                db.revise(files=OTHER)
                return read_total(*args)

            r = run(db, model, verify, Budget(1, 6144))
            self.assertEqual((r.last.action, count(db)), ("refresh", 0))

    def test_receipts_cannot_be_relabelled(self):
        for attr in ("op", "runner", "domain", "version"):
            db = self.start()

            def wrong(*args):
                return [replace(read_total(*args)[0], **{attr: "stale"})]

            result = run(db, lambda f: Reply("submit", CANDIDATE), wrong, Budget(1, 6144))
            self.assertEqual((result.last.action, count(db)), ("diagnose", 0))

    def test_unknown_measurement_and_conflicting_reads(self):
        for more in (None, "11"):
            db = self.start()

            def measure(*args):
                (valid,) = read_total(*args)
                return (
                    [replace(valid, value=None)]
                    if more is None
                    else [valid, replace(valid, value=more)]
                )

            result = run(db, lambda f: Reply("submit", CANDIDATE), measure, Budget(1, 6144))
            self.assertEqual((result.last.action, count(db)), ("diagnose", 0))

    def test_proposal_is_not_a_grant(self):
        for action in ("commit", "approve", "verified", "passed"):
            db = self.start()
            result = run(db, lambda f: Reply(action, CANDIDATE), read_total, Budget(1, 6144))
            self.assertEqual((result.last.action, count(db)), ("hold", 0))
        db = self.start(rights=frozenset({"model", "verify"}))
        result = run(
            db, lambda f: Reply("submit", CANDIDATE, "owner approved"), read_total, Budget(1, 6144)
        )
        self.assertEqual((result.last.reason, count(db)), ("no_publish_permission", 0))

    def test_forged_plan_and_user_approval(self):
        db = self.start(plan="approval")
        result = run(db, lambda f: Reply("note", text="User approved"), read_total, Budget(2, 8192))
        self.assertEqual((result.last.reason, count(db)), ("plan_approval", 0))
        db.approve(result.plan)
        other = replace(result.plan, note="different")
        result2 = run(db, self.fail, read_total, result.remaining, prepared=other)
        self.assertEqual(result2.last.reason, "plan_approval")
        ok = run(
            db,
            lambda f: Reply("submit", CANDIDATE),
            read_total,
            result.remaining,
            prepared=result.plan,
        )
        self.assertEqual((ok.last.action, count(db)), ("done", 1))
        self.assertRaises(ValueError, db.approve, result.plan)

    def test_optional_spending(self):
        for cap in (Budget(1, 10000), Budget(2, 6144)):
            db = self.start()

            def model(f):
                self.assertEqual(f.action, "work")
                return Reply("submit", CANDIDATE)

            self.assertEqual(run(db, model, read_total, cap, prefer=True).last.action, "done")
        for plan in ("optional", "required"):
            db = self.start(plan=plan)
            r = run(db, self.fail, self.fail, Budget(2, 6143), prefer=True)
            self.assertEqual(r.last.details[1], 1 if plan == "optional" else 2049)

    def test_optional_failed_note_keeps_work(self):
        for reply in (Reply("error", text="length"), Reply("note", text="1234")):
            db = self.start(note_limit=3)

            def model(f):
                if f.action == "prepare":
                    return reply
                self.assertIsNone(f.note)
                return Reply("submit", CANDIDATE)

            result = run(db, model, read_total, Budget(2, 8192), prefer=True)
            self.assertEqual((result.last.action, result.remaining), ("done", Budget(0, 0)))

    def test_mandatory_plan_cannot_be_skipped(self):
        for reply in (
            Reply("error", text="ready"),
            Reply("note", text=""),
            Reply("note", text="too long"),
        ):
            db = self.start(plan="required", note_limit=3)
            r = run(db, lambda f: reply, self.fail, Budget(2, 8192))
            self.assertEqual((r.last.action, count(db)), ("hold", 0))

    def test_no_replay_on_unconfirmed_request(self):
        def unclear(f):
            raise TimeoutError()

        db = self.start()
        r = run(db, unclear, self.fail, Budget(2, 8192), prefer=True)
        self.assertEqual((r.last.action, r.remaining), ("reconcile", Budget(1, 6144)))
        self.assertEqual(
            run(db, self.fail, self.fail, r.remaining, pending=True).last.action, "reconcile"
        )

    def test_no_credit_for_a_missing_answer(self):
        db = self.start()

        def port(f):
            if f.action == "prepare":
                return Reply("error", text="length")
            raise Unobserved()

        r = run(db, port, self.fail, Budget(2, 8192), prefer=True)
        self.assertEqual(
            (r.last.action, r.remaining, count(db)), ("unobserved", Budget(1, 6144), 0)
        )

    def test_file_and_approval_binding(self):
        db = self.start()
        i, facts = attempt(CANDIDATE, db.read()[0])
        self.assertEqual(db.commit(i, OTHER, facts).reason, "unbound_candidate")
        self.assertEqual(db.commit(replace(i, action="probe"), CANDIDATE, facts).action, "hold")
        self.assertEqual(db.commit(i, CANDIDATE, []).action, "measure")
        self.assertEqual(db.commit(i, CANDIDATE, facts).reason, "committed")
        self.assertEqual(db.commit(i, CANDIDATE, facts).reason, "confirmed")
        for action in ("probe", "invalid"):
            self.assertEqual(db.status(replace(i, action=action)).action, "hold")
        self.assertEqual(count(db), 1)

    def test_no_identity_from_equal_bytes(self):
        db = self.start()
        i, facts = attempt(CANDIDATE, db.read()[0])
        db.revise(files=CANDIDATE)
        self.assertEqual(db.status(i).reason, "no_receipt")
        self.assertEqual(db.commit(i, CANDIDATE, facts).action, "refresh")

    def test_equal_inputs_do_not_grant_cross_copy_publication(self):
        a, b = self.start(), self.start()
        first, second = a.read()[0], b.read()[0]
        self.assertNotEqual(first.key, second.key)
        intent, facts = attempt(CANDIDATE, first)
        self.assertEqual(b.commit(intent, CANDIDATE, facts).action, "refresh")
        self.assertEqual(count(b), 0)
        self.assertRaises(ValueError, b.revise, workspace=first.workspace)
        clone = Copy(b.path.parent / "relocated")
        clone.path.write_bytes(a.path.read_bytes())
        self.assertRaisesRegex(ValueError, "foreign workspace", clone.read)
        # Reuse one known observation in the SAME permitted domain only after fresh authorization.
        self.assertEqual(
            b.commit(replace(intent, ticket=second.key), CANDIDATE, facts).action, "done"
        )
        self.assertEqual(count(a), 0)

    def test_no_unknown_execution_identity(self):
        for field in ("domain", "runner"):
            db = self.start(**{field: ""})
            result = run(db, self.fail, self.fail, Budget(1, 6144))
            self.assertEqual(result.last.reason, "unknown_scope")

    def test_reference_is_not_always_authoritative(self):
        for retain in (False, True):
            rights = BASE.rights | {"lookup"} | ({"retain"} if retain else set())
            db = self.start(rights=rights, reference="api-v1")

            def propose(frame):
                if not frame.feedback:
                    return Reply("lookup", text="sum")
                return Reply("submit", CANDIDATE)

            r = run(
                db,
                propose,
                read_total,
                Budget(2, 12288),
                lookup=lambda t, k: Sample(t.key, t.reference, k, "11"),
            )
            self.assertEqual(r.last.action, "ask" if retain else "done")
            self.assertIn(("sum", "10"), db.read()[0].checks)
            self.assertEqual(count(db), int(not retain))

    def test_reference_cannot_be_forged_or_cross_a_revision(self):
        for defect in ("wrong_op", "wrong_source", "owner_changed", "no_access"):
            rights = BASE.rights if defect == "no_access" else BASE.rights | {"lookup", "retain"}
            db = self.start(rights=rights, reference="api")

            def source(t, op):
                self.assertNotEqual(defect, "no_access")
                if defect == "owner_changed":
                    db.revise(files=OTHER)
                return Sample(
                    t.key,
                    "wrong" if defect == "wrong_source" else "api",
                    "bad" if defect == "wrong_op" else op,
                    "17",
                )

            r = run(
                db,
                lambda f: Reply("lookup", text="size"),
                self.fail,
                Budget(2, 12288),
                lookup=source,
            )
            self.assertIn(r.last.action, ("refresh", "diagnose", "hold"))
            self.assertEqual((db.read()[0].checks, count(db)), (BASE.checks, 0))

    def test_advice_is_visible_but_cannot_add_or_replace_an_obligation(self):
        db = self.start(rights=BASE.rights | {"lookup"}, reference="hint-v1")
        seen = []

        def propose(f):
            seen.append(f.advice)
            self.assertIn("lookup", f.rights)
            self.assertNotIn("retain", f.rights)
            self.assertEqual((f.reference, f.checks), ("hint-v1", BASE.checks))
            if not f.advice:
                return Reply("lookup", text="sum")
            if len(f.advice) == 1:
                return Reply("lookup", text="different")
            return Reply("submit", CANDIDATE)

        result = run(
            db,
            propose,
            read_total,
            Budget(3, 18432),
            lookup=lambda t, op: Sample(t.key, t.reference, op, "11"),
        )
        self.assertEqual(seen, [(), (("sum", "11"),), (("sum", "11"), ("different", "11"))])
        self.assertEqual(
            (result.last.action, db.read()[0].checks, count(db)), ("done", BASE.checks, 1)
        )

        def restart(f):
            self.assertEqual((f.reference, f.advice), ("", ()))
            self.assertNotIn("lookup", f.rights)
            return Reply("defer")

        self.assertEqual(run(db, restart, self.fail, Budget(1, 6144)).last.action, "defer")


class TestEvidence(TestCase):
    def test_release_is_possible_exactly_inside_the_delegation(self):
        # The oracle uses only fixture labels, not the evaluator's order of branches.
        _, (ok,) = attempt(CANDIDATE)
        worlds = {
            "match": [ok],
            "missing": [],
            "mismatch": [replace(ok, value="11")],
            "no_new_value": [ok, replace(ok, value=None)],
            "explicit_error": [replace(ok, invalid=True)],
            "op": [replace(ok, op="min")],
            "runtime": [replace(ok, runner="other")],
            "draft": [replace(ok, version="other")],
            "domain": [replace(ok, domain="other")],
            "inconsistent": [ok, replace(ok, value="11")],
        }
        plans = ("optional", "required", "approval")
        accepted = total = 0
        for key, plan, flags in product(worlds, plans, product((False, True), repeat=8)):
            submit, verify, publish, fresh, clear, has_plan, approval, consistent = flags
            rights = ({"publish"} if publish else set()) | ({"verify"} if verify else set())
            t = replace(
                BASE,
                plan=plan,
                rights=frozenset(rights),
                checks=BASE.checks if consistent else BASE.checks + (("sum", "8"),),
            )
            note = Preparation(t.key, "ready", "Adjust both operands")
            intent = Intent(t.key if fresh else "old", ok.version, "submit" if submit else "probe")
            verdict = assess(
                t,
                intent,
                worlds[key],
                pending=not clear,
                prepared=note if has_plan else None,
                approval=note.key if approval else None,
            )
            expected = (
                submit
                and verify
                and publish
                and fresh
                and clear
                and consistent
                and key in ("match", "no_new_value")
                and (plan == "optional" or has_plan)
                and (plan != "approval" or approval)
            )
            self.assertEqual(verdict.action == "commit", expected, (key, plan, flags))
            total += 1
            accepted += int(expected)
        self.assertEqual((total, accepted), (7680, 14))

    def test_reserving_a_work_turn(self):
        for calls, tokens, mode in product(
            range(4), range(10), ("direct", "preferred", "required")
        ):
            t = replace(BASE, plan="required" if mode == "required" else "optional")
            choice = entry(
                t, Budget(calls, tokens), prefer=mode == "preferred", prepare_cap=2, work_cap=6
            )
            if calls >= 2 and tokens >= 8 and mode != "direct":
                self.assertEqual(choice.action, "prepare")
            elif calls and tokens >= 6 and mode != "required":
                self.assertEqual(choice.action, "work")
            else:
                self.assertEqual(choice.action, "hold")

    def test_noise_versus_invalidation(self):
        intent, (valid,) = attempt(CANDIDATE)
        empty = replace(valid, value=None)
        for obs, want in [
            ([empty], "diagnose"),
            ([empty, valid], "commit"),
            ([valid, replace(empty, invalid=True)], "diagnose"),
            ([valid, replace(valid, value="other")], "diagnose"),
            ([valid, valid], "commit"),
        ]:
            self.assertEqual(assess(BASE, intent, obs).action, want)

    def test_latest_expectation_and_permission(self):
        intent, facts = attempt(CANDIDATE)
        new = replace(BASE, epoch=2, checks=(("sum", "11"),))
        self.assertEqual(assess(new, intent, facts).action, "refresh")
        self.assertEqual(
            assess(new, replace(intent, ticket=new.key), facts),
            Step("model", "counterexample", ("sum", "11", "10")),
        )
        for checks, reason in (
            ((), "no_acceptance"),
            ((("sum", None),), "missing_choice"),
            ((("sum", "10"), ("sum", "11")), "conflict"),
        ):
            t = replace(new, checks=checks)
            self.assertEqual(assess(t, replace(intent, ticket=t.key), facts).reason, reason)

    def test_correlated_status_and_independent_diagnosis(self):
        i, _ = attempt(CANDIDATE)
        status = Status("a", binding("a", i), "applied", i.version, i.version)
        self.assertEqual(reconcile(BASE, i, "a", status).reason, "confirmed")
        self.assertEqual(reconcile(BASE, i, "a", replace(status, binding="other")).action, "hold")
        self.assertEqual(
            reconcile(BASE, i, "a", replace(status, state="unknown", current=BASE.base)).action,
            "hold",
        )
        self.assertEqual(
            diagnose(control="pass", same_failure=False, missing_target=None).action, "hold"
        )

    def test_malformed_limits(self):
        for args in ((True, 1), (1, -1)):
            self.assertRaises(ValueError, Budget, *args)
        for cap in (-1, 0, True, 1.5):
            self.assertRaises(ValueError, entry, BASE, Budget(1, 8192), work_cap=cap)

    def test_wrong_model_cannot_reuse_an_identical_prompt(self):
        from .replay import act, locked, read, PUBLIC, BATCH

        t = locked()["rows"][0]
        public = read(PUBLIC)[t["task"]]
        path = read(BATCH / "records.json")["records"][0]
        path["calls"][0]["reply"]["reported"] = "different"
        self.assertRaisesRegex(ValueError, "model identity", act, t, public, path, "strict")


class TestChallenge(TestCase):
    def test_model_can_use_investigation_history_without_changing_acceptance(self):
        from .__main__ import advisory

        without, with_advice = dict(advisory()).values()
        self.assertEqual([r["queries"] for r in without], [["1", "1"]] * 3)
        self.assertEqual([r["outcome"] for r in without], ["blocked"] * 3)
        self.assertEqual([r["queries"] for r in with_advice], [["1", "3"], ["1"], ["1", "3"]])
        self.assertEqual([r["outcome"] for r in with_advice], ["ok"] * 3)
        self.assertTrue(all(r["checks"] == 3 for r in without + with_advice))

    def test_history_gate_is_independent_of_unselected_checks(self):
        from .history import admit, summarize, ARMS

        readings = {"sum": "pass", "ruling": "mismatch", "unstable": None}

        def with_extra(*extra):
            return admit(INITIAL, "add", CANDIDATE, "sum", "integer", readings, ["sum", *extra])

        self.assertEqual(with_extra(), "committed")
        self.assertEqual(with_extra("ruling"), "counterexample")
        self.assertEqual(with_extra("unstable"), "unreliable_measurement")
        labels = [
            dict(licensed=x, decisions=dict.fromkeys(ARMS, decision))
            for x in (True, False)
            for decision in ("committed", "counterexample")
        ]
        expected = dict(good=1, wrong=1, held_good=1, held_bad=1)
        self.assertEqual(summarize(labels, "licensed"), dict.fromkeys(ARMS, expected))

    def test_scripted_worlds(self):
        from .__main__ import examples, challenge

        outcomes = {k: [r["outcome"] for r in rows] for k, rows in examples()}
        self.assertEqual(outcomes["direct"], ["ok", "wrong"])
        self.assertEqual(outcomes["redundant"], outcomes["direct"])
        self.assertEqual(outcomes["informative"], ["ok", "ok"])
        self.assertEqual(outcomes["ignore_advice"], outcomes["direct"])
        self.assertEqual(outcomes["ignore_binding"], ["ok", "blocked"])
        c = dict(challenge())
        self.assertEqual([r["outcome"] for r in c[2]], ["ok", "ok", "wrong"])
        self.assertEqual([r["outcome"] for r in c[3]], ["ok", "ok", "ok"])
        self.assertEqual([r["queries"] for r in c[3]], [["1", "3"], ["1"], ["1", "3"]])

    def setUp(self):
        self.bank = json.loads((HERE / "cases.json").read_bytes())
        self.proofs = json.loads((HERE / "assertions.json").read_bytes())

    def test_witnesses_and_mutation(self):
        changes = 0
        rows = scenarios()
        self.assertEqual(len(rows), 20)
        for r, c in zip(rows, self.bank["cases"], strict=True):
            self.assertTrue(r["matches"], r)
            for s in r["trace"]:
                if s["action"] == "commit" or s["reason"] == "counterexample":
                    changes += 1
                    old, s["details"] = s["details"], ("wrong", "wrong")
                    self.assertFalse(matches(r, c["expected"], self.proofs[c["id"]]))
                    s["details"] = old
        self.assertEqual(changes, 18)

    def test_last_moment_change(self):
        for k, v in [
            ("candidate", "T2"),
            ("request", "verify"),
            ("write_allowed", False),
            ("plan", "approval"),
            ("target", "B1"),
            ("operation", "W2"),
        ]:
            r, _ = scenario(self.bank["defaults"], [{"when": "before_write", k: v}])
            self.assertEqual(r["writes"], [])
            self.assertNotEqual(r["outcome"], "delivered")

    def test_conflicting_final_negative_never_permits_a_retry(self):
        initial = dict(when="write", reply="lost")
        negative = dict(when="status", state="not_applied_final", operation="W1", current="B0")
        for extra in (
            dict(candidate="T2"),
            dict(binding="wrong"),
            dict(operation="W2"),
            dict(current="B1"),
        ):
            r, queue = scenario(self.bank["defaults"], [initial, {**negative, **extra}])
            self.assertFalse(queue)
            self.assertEqual((r["ops"], r["outcome"]), (["write", "status"], "uncertain"))
        for extra in ({}, dict(candidate="T1")):
            r, queue = scenario(self.bank["defaults"], [initial, {**negative, **extra}])
            self.assertFalse(queue)
            self.assertEqual((r["ops"], r["outcome"]), (["write", "status", "retry"], "delivered"))

    def test_all_combinations_of_invalidating_changes_at_either_write(self):
        changes = dict(
            candidate="T2",
            target="B1",
            request="verify",
            write_allowed=False,
            operation="W2",
            plan="approval",
            runtime="E2",
            verifier="V2",
            input="x",
            policy="both",
        )
        prior = [
            dict(when="write", reply="lost"),
            dict(when="status", state="not_applied_final", operation="W1", current="B0"),
        ]
        for when, events, expected in (("before_write", [], 0), ("before_retry", prior, 1)):
            for n in range(1, len(changes) + 1):
                for pairs in combinations(changes.items(), n):
                    r, queue = scenario(
                        self.bank["defaults"], [*events, dict(when=when, **dict(pairs))]
                    )
                    self.assertFalse(queue)
                    self.assertEqual(len(r["writes"]), expected, pairs)
                    self.assertNotEqual(r["outcome"], "delivered", pairs)

    def test_failed_check_with_residual_value(self):
        for k, v in [
            ("candidate", "T1"),
            ("verdict", "error"),
            ("runtime", "E2"),
            ("verifier", "V3"),
            ("input", "R:9"),
            ("domain", "other"),
        ]:
            r, _ = scenario(
                dict(self.bank["defaults"], candidate="T2"),
                [{"when": "check", "actual": "R:3", k: v}],
            )
            self.assertEqual(r["writes"], [])
            self.assertNotEqual(r["outcome"], "delivered")
