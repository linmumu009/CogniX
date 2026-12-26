"""Design §21. Knowing the answer and retaining a checkable record can diverge."""

import unittest

from checks.certificate import check

from .fixtures import Data, action, session, step, task


def records() -> Data:
    def reading(key: str, price: int) -> Data:
        return action(
            key,
            price,
            requires=["original"],
            outcomes=[{"label": case, "cases": [case], "add": [key]} for case in ["a", "b"]],
        )

    raw = task(
        reading("preview", 1),
        reading("signed", 2),
        action(
            "replace",
            kind="change",
            requires=["original"],
            outcomes=[{"label": "ok", "add": ["built"], "remove": ["original", "preview"]}],
        ),
        action("verify", requires=["built"]),
    )
    raw["initial"] = ["original"]
    raw["goals"].append({"id": "why", "identify": True, "evidence": [["signed"]]})
    return raw


class Retention(unittest.TestCase):
    def test_identical_information_changes_price_when_the_required_proof_changes(self) -> None:
        raw = records()
        for durable in [True, False]:
            if not durable:
                del raw["goals"][1]["evidence"]
            for case in raw["cases"]:
                with self.subTest(durable=durable, case=case):
                    a = session(raw)
                    d = a.decide(proof=True)
                    check(raw, d)
                    self.assertEqual(d["minimum"], 4 if durable else 3)
                    self.assertEqual(d["options"]["preview"]["minimum"], 5 if durable else 3)
                    step(a, "evidence", case, "signed" if durable else "preview")
                    step(a, "copy", "ok", "replace")
                    step(a, "proof", "ok", "verify")
                    final = a.decide()
                    self.assertEqual(final["status"], "deliver")
                    self.assertEqual(final["goals"]["why"]["answer"], case)
                    self.assertEqual(a.available, 0 if durable else 1)
                    self.assertNotIn("preview", a.state.facts)

    def test_memory_alone_cannot_recover_a_lost_voucher(self) -> None:
        raw = records()
        raw["goals"][1]["evidence"] = [["preview"], ["signed"]]
        raw["budget"] = 8
        # This operation also needs the preview, even while the proof obligation is waived.
        raw["actions"][2]["requires"].append("preview")
        a = session(raw)
        a.revise(1, frozenset(["ready"]), a.problem.permissions)
        step(a, "seen", "a", "preview")
        step(a, "copy", "ok", "replace")
        a.revise(2, frozenset(["ready", "why"]), a.problem.permissions)
        d = a.decide()
        self.assertEqual(d["goals"]["why"]["answer"], "a")
        self.assertFalse(d["goals"]["why"]["met"])
        self.assertEqual((d["status"], d["choice"], a.available), ("no_strategy", None, 6))

    def test_permission_to_retain_a_record_does_not_make_retention_free(self) -> None:
        raw = records()
        raw["actions"][1] = action(
            "preserve",
            kind="change",
            permissions=["retain"],
            requires=["preview"],
            outcomes=[{"label": "saved", "add": ["signed"]}],
        )
        self.assertEqual(session(raw).decide()["status"], "no_strategy")
        raw["permissions"].append("retain")
        raw["budget"] = 3
        d = session(raw).decide()
        self.assertEqual((d["status"], d["slack"]), ("over_budget", -1))
        raw["budget"] = 4
        a = session(raw)
        step(a, "read", "b", "preview")
        d = a.decide()
        self.assertEqual(d["feasible"], ["preserve"])
        self.assertEqual(d["options"]["replace"]["status"], "no_strategy")
        step(a, "save", "saved", "preserve")
        step(a, "copy", "ok", "replace")
        step(a, "verified", "ok", "verify")
        self.assertEqual((a.decide()["status"], a.available), ("deliver", 0))
