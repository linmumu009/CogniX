"""Adversarial checks for failure accounting and post-lock diagnostics."""
from itertools import combinations
from fractions import Fraction
from unittest import TestCase
from discovery.record import digest
from .opportunities import views, detection, questions, lossless, budget_pairs, triggered_gate
from .portability import compare_statuses


def draft(**values):
    return {
        **dict(
            group="g",
            panel="n",
            model="Q",
            mode="default",
            task="v2",
            rep=1,
            need="submit",
            arm="P",
            used=3,
            eligible=True,
            known_hit=True,
            exposed=True,
            conflict=True,
            binding="old",
            good=False,
            wrong=True,
            held=False,
            ask=False,
            op="submit",
            why="ok",
            draft=True,
            comparable=3,
            draft_conflicts=2,
            unknown=0,
            reviewed=False,
            shown=0,
            tokens=20,
            success=False,
        ),
        **values,
    }


class Diagnostics(TestCase):
    def test_overfitting_a_counterexample_increases_residual_errors(self):
        p = draft()
        k = draft(arm="K", reviewed=True, conflict=False, binding="new")
        group = {"P": p, "K": k}
        late = triggered_gate([group], "three", "K")
        extra = triggered_gate([group], "extended", "K")
        self.assertEqual((late["caught"], late["got_through"], late["measure"]), (1, 0, 3))
        self.assertEqual((extra["caught"], extra["newly_through"], extra["measure"]), (0, 1, 6))
        self.assertEqual(lossless([(p, k)])["escaped"], 1)
        self.assertEqual(
            triggered_gate([{"P": p, "K": dict(k, binding="old", conflict=True)}], "extended", "K")[
                "measure"
            ],
            3,
        )

    def test_cannot_treat_unknown_as_a_successful_correction(self):
        p = draft()
        indeterminate = draft(arm="A", unknown=1, conflict=False, reviewed=True)
        unavailable = draft(arm="S", op="hold", wrong=False, held=True)
        self.assertEqual(lossless([(p, indeterminate)])["unknown"], 1)
        self.assertEqual(lossless([(p, dict(indeterminate, conflict=True))])["still"], 1)
        self.assertEqual(lossless([(p, unavailable)])["lost_points"], 2)

    def test_shared_view_is_one_draw(self):
        group = {a: draft(arm=a, shown=int(a == "A")) for a in "PSKA"}
        source = {
            "g": {
                "rows": [dict(arm=a, call=int(a == "A")) for a in "SKA"],
                "calls": [dict(request="x"), dict(request="y")],
            }
        }
        c = views([group], source, "extended")
        self.assertEqual((c["eligible"], c["unique"], c["SK"], c["SA"], c["KA"]), (1, 2, 0, 1, 1))
        group["K"]["tokens"] += 1
        with self.assertRaises(ValueError):
            views([group], source, "extended")

    def test_match_only_complete_conditions(self):
        one = {"P": draft()}
        alt = {"P": draft(mode="none")}
        self.assertEqual(budget_pairs([one, alt])["wrong", 1, 1], 1)
        for broken in ([one], [one, one], [one, {"P": draft(mode="none", need="ask")}]):
            with self.assertRaises(ValueError):
                budget_pairs(broken)

    def test_exact_finite_sample_probability(self):
        for n in range(1, 9):
            for d in range(n + 1):
                for k in range(n + 1):
                    allsets = list(combinations(range(n), k))
                    hit = sum(any(i < d for i in sample) for sample in allsets)
                    self.assertEqual(detection(n, d, k), Fraction(hit, len(allsets)))
        with self.assertRaises(ValueError):
            detection(2, 1, 3)

    def test_question_topic_and_factual_support_are_orthogonal(self):
        q = dict(task="t6", question="Which customer?")
        key = digest(q)[:16]
        judge = {key: dict(topic=True, facts="false", note="contradictory observation")}
        sheet = [dict(q, id="i", op="ask")]
        x = questions(sheet, [dict(id="i", panel="n", ask=True)], judge)
        self.assertEqual(x[key], ("n", "t6", True, True, "false"))
        with self.assertRaises(ValueError):
            questions(sheet, [], {})

    def test_localize_disagreement_without_changing_blind_verdict(self):
        def fake(files, tests):
            if len(tests) == 2:
                return {"0": "pass", "32": "mismatch"}
            return {k: "exception" if k == "33" else "pass" for k in tests}

        desired = ["ok"] * 35
        result = compare_statuses(
            fake, {}, "return x;", [dict(x=i, target=i) for i in range(35)], desired
        )
        self.assertEqual(result["changed"], {"33": "error"})
        self.assertEqual(result["unstable"], [])
        self.assertEqual(desired, ["ok"] * 35)
