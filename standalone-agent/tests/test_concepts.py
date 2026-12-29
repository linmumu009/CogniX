"""Stage 5C, including counterexamples, authority, fresh-episode learning and replay."""

from __future__ import annotations

from contextlib import redirect_stderr, redirect_stdout
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from concepts import Book, certify, derive, recover
from concepts.__main__ import EXAMPLES, ROOT, main
from concepts.history import import_reviews
from concepts.machines import programs
from checks.concepts.boundaries import controls
from checks.concepts.cases import card, cube
from checks.concepts.oracle import evaluate, exercise, check_result
from checks.concepts.study import audit
from random import Random


def sample():
    return json.loads((EXAMPLES / "new.json").read_text("utf8"))


def sources():
    return json.loads((EXAMPLES / "past.json").read_text("utf8"))


def trained():
    b = Book()
    import_reviews(b, sources())
    return b


def submit(s, y):
    q = s.decide()["question"]
    s.receive({"ticket": q["ticket"], "value": y})


def answer(t, skip=None, invert=False):
    words = [r["x"] for r in t["items"]]
    if skip is not None:
        words = [x[:skip] + x[skip + 1 :] for x in words]
    return [(x.count("1") + int(invert)) % 2 for x in words]


class Formation(unittest.TestCase):
    def test_handoff_ambiguous_then_executable(self):
        pair = json.loads((EXAMPLES / "two.json").read_text("utf8"))
        three = json.loads((ROOT / "examples/inquiry/remember.json").read_text("utf8"))
        short = derive([pair])
        self.assertEqual(short["status"], "ambiguous")
        self.assertEqual(set(short["research"]["predictions"]), {0, 1})
        d = derive([three, pair])
        self.assertEqual(d["status"], "certified")
        self.assertEqual(d["program"]["next"], [[0, 1], [1, 0]])
        self.assertGreater(d["fits"], 1)

    def test_uncertified_counterexamples_are_real(self):
        for m in programs():
            result = certify(m)
            if not result["all_widths"]:
                x, y = result["pair"]
                self.assertEqual(m.run(x), m.run(y))
                self.assertEqual(sum(a != b for a, b in zip(x, y)), 1)
                i = next(i for i, (a, b) in enumerate(zip(x, y)) if a != b)
                self.assertEqual(
                    recover(m, x[:i] + "?" + x[i + 1 :], m.run(x))["status"], "unknown"
                )

    def test_recovery_is_scoped_to_one_erasure(self):
        m = next(m for m in programs() if certify(m)["all_widths"])
        self.assertEqual(recover(m, "1?0", m.run("100"))["word"], "100")
        for raw in ("??", "001", ""):
            self.assertNotIn("word", recover(m, raw, 0))
        with self.assertRaises(ValueError):
            recover(m, "1?1", False)

    def test_only_verified_distinctions_become_sources(self):
        t = json.loads((EXAMPLES / "two.json").read_text("utf8"))
        for changed in (dict(t, lost=2), dict(t, records=t["records"][:1])):
            with self.assertRaises(ValueError):
                derive([changed])

    def test_promotion_needs_an_independent_width(self):
        b = Book()
        history = sources()
        reports = import_reviews(b, history[:2])
        self.assertEqual([r["next_memory"]["state"] for r in reports], ["ambiguous", "proposed"])
        self.assertEqual(b.start(sample()).decide()["binding"]["state"], "none")
        again = dict(history[1], scope="repeat")
        self.assertEqual(import_reviews(b, [again])[0]["next_memory"]["state"], "proposed")
        last = import_reviews(b, history[-1:])[0]
        self.assertEqual(last["change"], "validated")
        self.assertEqual(last["initial_forecast"], last["readings"])
        self.assertEqual(b.start(sample()).decide()["question"]["method"], "reuse")

    def test_unrepresentative_holdout_is_not_promotion(self):
        h = sources()
        b = Book()
        import_reviews(b, h[:2])
        sparse = dict(h[2], observations=h[2]["observations"][:3])
        self.assertEqual(import_reviews(b, [sparse])[0]["next_memory"]["state"], "proposed")

    def test_actual_failure_cannot_confirm_prediction(self):
        h = sources()
        h[-1]["observations"][1][1] ^= 1
        report = import_reviews(Book(), h)[-1]
        self.assertNotEqual(report["initial_forecast"], report["readings"])
        self.assertNotEqual(report["next_memory"]["state"], "tested")

    def test_partial_confirmations_only_propose(self):
        b = Book()
        import_reviews(b, sources()[:2])
        t = sample()
        s = b.start(t)
        while s.decide()["status"] == "ask":
            row = s.decide()["question"]["item"]
            submit(s, s.result()["initial_forecast"][row])
        b.commit(s)
        self.assertEqual(b.inspect(t["criterion"])["state"], "proposed")

    def test_impossible_to_explain_is_not_no_experience(self):
        row = dict(sources()[0], observations=[["10", 1], ["01", 0], ["11", 1]])
        b = Book()
        end = import_reviews(b, [row])[0]
        self.assertEqual(end["status"], "settled")
        gap = end["next_memory"]
        self.assertEqual(gap["state"], "unexplained")
        self.assertEqual(gap["conflict"], ["1", "2"])
        self.assertEqual(b.propose(row["criterion"], "a", [3], 10)["reason"], "outside_search")

    def test_permutation_and_long_words(self):
        p = trained().inspect(sample()["criterion"])["program"]
        for n in (7, 19, 63, 1025):
            word = "10110" * (n // 5) + "0" * (n % 5)
            self.assertEqual(evaluate(p, word), evaluate(p, "".join(sorted(word))))


class Transfer(unittest.TestCase):
    def test_nonidentical_route_equal_proof_requirement(self):
        hot = trained().start(sample())
        cold = Book().start(sample())
        self.assertNotEqual(hot.decide()["question"]["item"], cold.decide()["question"]["item"])
        self.assertNotIn("answer", hot.decide())
        submit(hot, 1)
        self.assertEqual(hot.decide()["evidence"], ["目录"])
        self.assertEqual(hot.decide()["spent"], 1)

    def test_partial_binding_does_not_guess_a_unique_role(self):
        s = trained().start(sample())
        submit(s, 0)
        status = s.decide()
        self.assertEqual(status["binding"]["state"], "competing")
        self.assertEqual(len(status["binding"]["possible_omissions"]), 3)
        self.assertEqual(status["question"]["method"], "adapt")
        submit(s, 1)
        self.assertEqual(s.decide()["evidence"], ["附录"])

    def test_shuffled_irrelevant_field_local_only(self):
        for j in range(5):
            b = trained()
            t = cube(Random(j), 5)
            t["criterion"] = sample()["criterion"]
            previous = b.inspect(t["criterion"])
            r = audit(b, t, answer(t, j))
            self.assertEqual(r["binding"]["possible_omissions"], [t["fields"][j]])
            self.assertEqual(r["event"], "local_revision")
            self.assertEqual(b.inspect(t["criterion"]), previous)

    def test_reverse_resets_then_relearns(self):
        b = trained()
        t = cube(Random(4), 5)
        t["criterion"] = sample()["criterion"]
        previous = b.inspect(t["criterion"])
        r = audit(b, t, answer(t, invert=True))
        self.assertEqual(r["event"], "withdrawn")
        self.assertEqual(r["epoch"], previous["epoch"] + 1)
        self.assertNotIn("program", b.inspect(t["criterion"]))
        for n in (2, 3, 4):
            other = cube(Random(n), n)
            other["criterion"] = t["criterion"]
            audit(b, other, answer(other, invert=True))
        after = b.inspect(t["criterion"])
        self.assertEqual(after["state"], "tested")
        self.assertNotEqual(after["program"], previous["program"])

    def test_repeated_hints_are_distinct_obligations(self):
        t = card(Random(0), 3, ["111"] * 4, 2)
        y = [0, 1, 0, 1]
        r, _ = exercise(t, y.__getitem__)
        self.assertEqual(len(r["paid"]), 4)
        check_result(t, r["paid"], r["verdict"], y)

    def test_pause_requires_fresh_passive_support_before_paid_validation(self):
        b = trained()
        key = sample()["criterion"]
        t = cube(Random(88), 5)
        t["criterion"] = key
        audit(b, t, answer(t, invert=True))
        self.assertEqual(b.propose(key, "next", [2, 3, 4], 20)["reason"], "await_ordinary_support")
        for n in (4, 6):
            t = cube(Random(n), n)
            t.update(criterion=key, goal={"at_least": 2 ** (n - 1)})
            _, s = exercise(t, answer(t, invert=True).__getitem__, book=b)
            b.commit(s)
            self.assertEqual(b.inspect(key)["state"], "proposed")
            self.assertEqual(b.inspect(key)["research_paused"], n == 4)
        permission = b.propose(key, "next", [2, 3, 4], 20)
        self.assertEqual(permission["purpose"], "validate")
        trial = permission["task"]
        audit(b, trial, answer(trial, invert=True))
        self.assertEqual(b.inspect(key)["state"], "tested")

    def test_evidence_preserves_ordinary_support_witness(self):
        b = trained()
        t = sample()
        s = b.start(t)
        submit(s, 1)
        b.commit(s)
        self.assertEqual(b.inspect(t["criterion"])["field_witness"], t["scope"])
        change = cube(Random(19), 5)
        change["criterion"] = t["criterion"]
        audit(b, change, answer(change, invert=True))
        self.assertFalse(b.inspect(t["criterion"])["research_paused"])

    def test_auth_and_price_overrule_history(self):
        t = sample()
        b = trained()
        for raw, code in [(dict(t, blocked=["图注"]), "blocked"), (dict(t, budget=4), "over_budget")]:
            s = b.start(raw)
            self.assertEqual(s.decide()["status"], code)
            self.assertNotIn("question", s.decide())
            with self.assertRaises(ValueError):
                s.receive({"ticket": "no", "value": 0})
            with self.assertRaises(ValueError):
                b.commit(s)

    def test_criterion_switch_is_independent(self):
        before = trained().start(dict(sample(), criterion="only size")).result()
        self.assertEqual(before["initial_memory"]["state"], "empty")
        self.assertIsNone(before["initial_forecast"])

    def test_pre_read_outcome_changes_next_action(self):
        b = trained()
        twins = [b.start(sample()) for _ in range(2)]
        self.assertEqual(twins[0].result(), twins[1].result())
        for i, s in enumerate(twins):
            submit(s, i)
            self.assertEqual(s.result()["history"][0]["reply"], i)
        self.assertEqual([s.decide()["status"] for s in twins], ["ask", "settled"])


class Experience(unittest.TestCase):
    def test_receipt_rejection_controls(self):
        self.assertEqual(controls()["rejections"], 10)

    def test_no_mutable_proof_or_forecast(self):
        t = sample()
        b = trained()
        view = b.inspect(t["criterion"])
        view["program"]["next"][0][0] = 5
        s = b.start(t)
        initial = s.result()
        t["items"].clear()
        s.result()["initial_forecast"].clear()
        s.decide()["question"]["cost"] = 0
        self.assertEqual(initial, s.result())
        submit(s, 0)
        s.result()["history"].clear()
        self.assertEqual(len(s.result()["history"]), 1)

    def test_interruption_replay_and_ledger_fork(self):
        b = trained()
        s = b.start(sample())
        submit(s, 0)
        copied = Book.load(json.loads(json.dumps(b.export())))
        restored = copied.start(sample(), s.result()["receipts"])
        self.assertEqual(restored.result(), s.result())
        submit(s, 1)
        submit(restored, 1)
        b.commit(s)
        copied.commit(restored)
        self.assertEqual(copied.export(), b.export())
        with self.assertRaises(ValueError):
            b.start(sample())
        with self.assertRaises(ValueError):
            b.commit(restored)

    def test_forgery_or_truncation_is_not_memory(self):
        for kind in ("tip", "event", "drop", "field"):
            raw = trained().export()
            if kind == "tip":
                raw["tip"] = "previous"
            if kind == "event":
                raw["events"][1]["task"]["criterion"] = "substitute"
            if kind == "drop":
                raw["events"].pop()
            if kind == "field":
                raw["program"] = "preapproved"
            with self.assertRaises(ValueError):
                Book.load(raw)

    def test_concurrent_commit_is_rejected(self):
        b = trained()
        s = b.start(sample())
        submit(s, 1)
        b.revoke(sources()[0]["scope"])
        with self.assertRaises(ValueError):
            b.commit(s)
        with self.assertRaises(ValueError):
            b.revoke(sources()[0]["scope"])

    def test_revoke_does_not_reset_other_meanings(self):
        b = trained()
        import_reviews(b, [dict(h, criterion="other", scope=h["scope"] + "b") for h in sources()])
        b.revoke(sources()[1]["scope"])
        replay = Book.load(b.export())
        self.assertEqual(replay.inspect("other")["state"], "tested")
        self.assertEqual(replay.inspect(sample()["criterion"])["state"], "empty")

    def test_invalid_materials(self):
        for change in [
            {"truth": 1},
            {"budget": False},
            {"fields": ["a", "a"]},
            {"goal": {"at_least": 0}},
            {"blocked": ["unavailable"]},
            {"items": [{"id": "a", "x": "000000", "cost": 0}]},
            {"goal": {"at_least": 7}},
            {"items": []},
            {"goal": "any"},
        ]:
            with self.assertRaises(ValueError):
                Book().start(dict(sample(), **change))


class Investigation(unittest.TestCase):
    def test_self_directed_research_from_one_partial_job(self):
        t = sample()
        b = Book()
        y = answer(t)
        first, s = exercise(t, y.__getitem__, book=b)
        self.assertLess(len(first["paid"]), len(y))
        b.commit(s)
        remaining = 30
        phases = []
        for i in range(6):
            request = b.propose(t["criterion"], str(i), [2, 3, 4, 5], remaining)
            if request["status"] != "propose":
                break
            card_ = request["task"]
            phases.append(request["purpose"])
            remaining -= request["cost"]
            audit(b, card_, answer(card_))
        self.assertIn("validate", phases)
        self.assertEqual(b.inspect(t["criterion"])["state"], "tested")
        self.assertGreaterEqual(remaining, 0)
        self.assertEqual(b.propose(t["criterion"], "end", [7], 20)["status"], "idle")

    def test_research_budget_is_not_automatic_permission(self):
        b = Book()
        h = sources()[:1]
        import_reviews(b, h)
        key = h[0]["criterion"]
        before = b.export()
        self.assertEqual(b.propose(key, "other", [], 100)["status"], "blocked")
        self.assertEqual(b.propose(key, "other", [2], 100)["status"], "blocked")
        self.assertEqual(b.propose(key, "other", [5, 6], 9)["status"], "over_budget")
        self.assertEqual(b.propose(key, "other", [5, 6], 10)["cost"], 10)
        self.assertEqual(b.export(), before)

    def test_plan_prices_each_claim_change(self):
        b = Book()
        import_reviews(b, sources()[:2])
        key = sample()["criterion"]
        proposal = b.propose(key, "further", [4, 5, 6, 7], 22)
        self.assertEqual(proposal["purpose"], "validate")
        self.assertEqual(proposal["predictions"], answer(proposal["task"]))
        self.assertEqual(proposal["cost"], len(proposal["task"]["items"]))


class Interface(unittest.TestCase):
    def test_resume_json_ignores_forged_conclusion(self):
        partial = self.cli("run", "--see", "0")
        partial.update(answer=False, status="settled", spent=0)
        with TemporaryDirectory() as folder:
            name = Path(folder) / "partial.json"
            name.write_text(json.dumps(partial), "utf8")
            end = self.cli("run", "--receipts", str(name), "--see", "1")
            self.assertEqual(end, self.cli("run", "--see", "0", "1"))
            self.assertEqual(end["delivery"]["spent"], 2)
            self.assertTrue(end["delivery"]["answer"])

    def cli(self, *args):
        log = io.StringIO()
        with redirect_stdout(log):
            self.assertEqual(main([*args, "--json"]), 0)
        return json.loads(log.getvalue())

    def test_files_replay_and_non_overwrite(self):
        with TemporaryDirectory() as folder:
            fn = str(Path(folder) / "history.json")
            self.cli("learn", "--save", fn)
            out = self.cli("inspect", "--book", fn, "--see", "0", "1")
            self.assertEqual(out["spent"], 2)
            blob = Path(fn).read_bytes()
            with redirect_stderr(io.StringIO()):
                self.assertEqual(main(["learn", "--save", fn]), 2)
            self.assertEqual(Path(fn).read_bytes(), blob)
            only = str(Path(folder) / "receipts.json")
            Path(only).write_text(json.dumps(out["receipts"]), "utf8")
            again = self.cli("inspect", "--book", fn, "--receipts", only)
            self.assertEqual(out, again)

    def test_cli_handoff_and_recovery(self):
        tag = self.cli("handoff", "--word", "1010111")["tag"]
        self.assertEqual(
            self.cli("handoff", "--recover", "101?111", "--tag", str(tag))["recovery"]["word"],
            "1010111",
        )
