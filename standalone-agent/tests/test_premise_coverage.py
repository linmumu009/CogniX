"""Do not grant a broader mandate or compare different versions under one name."""

from unittest import TestCase

from checks.premises.tasks import obj, pick
from checks.premise_review.coverage import findings, two_swaps
from discovery.record import encode
from premise_agent.domain import Job


class CoverageTests(TestCase):
    def test_exchanges_at_two_distinct_sites(self):
        axis = pick("a", "b", "c")
        a, b, c = [{"row": v, "col": v, "flag": v} for v in axis["enum"]]
        sample = Job(
            "indices",
            obj(row=axis, col=axis, flag=axis),
            [{"input": p, "output": 0} for p in (a, b, c)],
            "legacy",
            "authority",
        )
        pairs = list(two_swaps(sample))
        keys = set(map(encode, pairs))
        self.assertEqual(len(pairs), len(keys))
        self.assertNotIn(encode(b), keys)
        self.assertIn(encode({**a, "row": "b", "flag": "c"}), keys)
        self.assertEqual(len(keys), 24)

    def test_repaired_and_regressed_do_not_cancel(self):
        def result(errors):
            return dict(errors=errors, outside=errors, unknown=[])

        row = {"trial": {"key": "record"}}
        grade = dict(
            arms={
                "local.local": {
                    "state": "good",
                    "action": "replace",
                    "source": "local",
                    "tokens": 8,
                    "calls": 1,
                }
            }
        )
        data = {
            "test": dict(
                size=5,
                new=[3, 4],
                versions={"record": {"start": "a", "local": "b"}},
                observations={"a": result([1, 2]), "b": result([2, 3])},
            )
        }
        report = findings([("test", [(row, {}, grade)])], data)
        self.assertEqual(report["counts"]["cells"], 15)
        self.assertEqual(report["totals"]["local.local"]["miss"], 1)
        self.assertEqual(report["changed"]["local.local"], ["record"])
        self.assertEqual(
            report["failed_edits"]["record"]["local"],
            dict(fixed=[1], persistent=[2], introduced=[3], unresolved=[]),
        )
