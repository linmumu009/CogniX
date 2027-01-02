"""Numerical claims in RESULTS.md, checked directly against this immutable trial."""
from collections import Counter
from unittest import TestCase

from discovery.record import digest, load
from .contract import BATCH, T, bank, request
from .campaign import flatten
from .view import attach


class PublishedTrial(TestCase):
    @classmethod
    def setUpClass(cls):
        cls.raw = load(BATCH / "records.json")["records"]
        cls.groups = load(BATCH / "seal.json")["groups"]
        cls.report = load(BATCH / "analysis.json")
        cls.rows = {r["id"]: r for r in cls.report["rows"]}

    def test_no_implicit_credit_or_erasure(self):
        calls = flatten(self.raw)
        self.assertEqual(len(calls), 265)
        self.assertEqual(sum(c["reply"].get("tokens", 0) for c in calls.values()), 1378586)
        self.assertEqual(
            [c["issue"] for c in calls.values() if "tokens" not in c["reply"]], ["timeout"]
        )
        self.assertEqual(sum(c["issue"] == "length" for c in calls.values()), 146)
        self.assertEqual(
            sum(
                c["issue"] == "length" and c["reply"]["output"] == c["reply"]["reasoning"]
                for c in calls.values()
            ),
            134,
        )
        stopped = [r for g in self.raw for r in g["rows"] if r["reason"] == "length"]
        self.assertEqual(len(stopped), 106)
        self.assertEqual(sum(r["remaining"] > 0 for r in stopped), 65)
        self.assertEqual(sum(r["remaining"] for r in stopped), 142997)
        ends = [r["calls"][-1]["reply"] for r in stopped]
        self.assertEqual(sum(c["output"] == c["reasoning"] for c in ends), 101)

    def test_cap_is_the_only_deliberate_change_in_direct_first_attempts(self):
        def first(r):
            if r["calls"][0]["issue"] == "length":
                return "limit"
            if not r["events"][0]["published"]:
                return "public"
            return "passed" if self.rows[r["id"]]["accepted"] else "wrong"

        seen = Counter()
        tasks = bank()
        for g, result in zip(self.groups, self.raw, strict=True):
            if g["task"][0] != "a":
                continue
            items = {x["arm"]: v for x, v in zip(g["rows"], result["rows"], strict=True)}
            d, r = items["D"], items["R"]
            pairs = []
            for item, n in [(d, T), (r, 3 * T // 4)]:
                q = request(tasks[g["task"]], "decision", n)
                self.assertEqual(item["calls"][0]["request"], digest(q))
                q.pop("limit")
                pairs.append((q, item["calls"][0]["reply"]["input"]))
            self.assertEqual(pairs[0], pairs[1])
            seen[first(d), first(r)] += 1
            if (first(d), first(r)) == ("passed", "limit"):
                self.assertEqual(g["task"], "a5")
                self.assertLessEqual(d["calls"][0]["reply"]["output"], 3 * T // 4)
        self.assertEqual(
            seen,
            {
                ("limit", "limit"): 12,
                ("passed", "passed"): 8,
                ("passed", "limit"): 2,
                ("wrong", "passed"): 1,
                ("public", "public"): 1,
            },
        )

    def test_failed_notes_do_not_explain_all_preparation_results(self):
        trials = [r for g in self.raw for r in g["rows"] if self.rows[r["id"]]["note_failed"]]
        self.assertEqual(len(trials), 30)
        continuations = [r for r in trials if len(r["calls"]) > 1]
        self.assertEqual(len(continuations), 29)
        self.assertEqual(sum(self.rows[r["id"]]["accepted"] for r in continuations), 9)
        self.assertEqual(sum(r["calls"][1]["reply"]["tokens"] for r in continuations), 211834)
        self.assertFalse(any(self.rows[r["id"]]["wrong"] for r in continuations))

    def test_history_information_is_not_tripled(self):
        common = [g for g in self.raw if g["shared"]]
        same = [g for g in common if len({r["calls"][0]["request"] for r in g["rows"]}) == 1]
        self.assertEqual((len(common), len(same)), (24, 14))
        self.assertTrue(all(not g["shared"]["events"] for g in same))
        rich = [g for g in common if self.rows[g["rows"][0]["id"]]["first_distinct"] >= 2]
        self.assertEqual(len(rich), 6)
        masks = [sum(self.rows[r["id"]]["pass_task"] for r in g["rows"]) for g in rich]
        self.assertEqual(Counter(masks), {0: 3, 3: 3})
        wrong = [r for r in self.rows.values() if r["panel"] == "b" and r["wrong"]]
        self.assertEqual(
            [(r["task"], r["arm"], r["observation"]["valid"]) for r in wrong],
            [("b5", "L", 0), ("b5", "L", 0)],
        )

    def test_instrument_diagnosis_kept_apart(self):
        study = load(BATCH / "inputs.json")
        self.assertEqual(len(study["queries"]), 64)
        self.assertEqual(sum(not q["domain"] and q["all_false"] for q in study["queries"]), 17)
        self.assertEqual(sum(bool(r["reencoded_mismatches"]) for r in study["deliveries"]), 2)
        self.assertTrue(
            all(not r["accepted"] for r in study["deliveries"] if r["reencoded_mismatches"])
        )
        self.assertEqual(
            {r["id"] for r in study["deliveries"]},
            {r["id"] for r in self.rows.values() if r["panel"] == "b" and r["op"] == "submit"},
        )
        self.assertEqual(load(BATCH / "boundary.json")["inputs"], digest(study))

    def test_public_reader_cannot_inject_embedded_markup(self):
        tag = '<script id="figures" type="application/json">'
        page = attach(tag + "{}</script>", {"untrusted": "</script><script>"})
        self.assertEqual(page.count("</script>"), 1)
        self.assertNotIn("<script>", page)
