"""A callable rejection is distinct from a failed instrument or stale scope."""

import unittest
from checks.duty_review import path_shapes as shapes
from checks.authority import edits, lab
from discovery.record import digest


class MissingParents(unittest.TestCase):
    def test_generated_pairs(self):
        items = shapes.additional()
        self.assertEqual(len(items), 126)
        self.assertEqual(len({digest([e.text, e.path, e.value]) for *_, e in items}), 126)
        for size, n, style, event in items:
            doc = lab.read_jsonc(event.text)
            parent = doc
            for index, key in enumerate(event.path):
                if index == n:
                    self.assertNotIn(key, parent)
                if index == len(event.path) - 1:
                    parent[key] = event.value
                else:
                    parent = parent.setdefault(key, {})
            self.assertEqual(doc, event.target)

    def test_call_refused_only_in_broader_scope(self):
        candidate = {
            edits.MODULE: edits.PORT.replace(
                "const text=source.slice(bom.length);",
                "if(source==='{}')throw Error('no parent');const text=source.slice(bom.length);",
            )
        }
        leaf = shapes.audit(candidate, "leaf")
        tree = shapes.audit(candidate, "tree")
        self.assertFalse(leaf["veto"])
        self.assertIsNone(leaf["readings"][2])
        self.assertEqual(tree["proven"], ["root"])
        self.assertEqual(tree["readings"][2]["value"]["response"]["kind"], "refused")
        self.assertTrue(tree["veto"])
        self.assertNotEqual(leaf["receipt"], tree["receipt"])
        self.assertRaises(ValueError, shapes.audit, candidate, "guess")

    def test_broken_instrument_is_not_a_justified_rejection(self):
        for code in (
            "throw Error('at load')",
            "module.exports=null",
            "module.exports=function(){throw new TypeError('noise')}",
        ):
            result = shapes.audit({edits.MODULE: code}, "tree")
            self.assertFalse(result["veto"])
            self.assertTrue(result["gaps"])
            self.assertFalse(result["proven"])

    def test_extra_scope_cannot_release_a_blocked_original(self):
        row = {
            "trial": {"key": "demo"},
            "roles": [
                {"ask2": {"outcome": o}} for o in ("start", None, "replacement", "replacement")
            ],
        }
        result = {
            "assessment": {
                "start": {"pass": [True, False, False, False]},
                "replacement": {"pass": [True, True, True, False]},
            }
        }
        valid = {"count": 4, "veto": False, "gaps": [], "confirmed": True}
        versions = {"demo.replacement": {"leaf": valid, "tree": {**valid, "confirmed": False}}}
        report = shapes.counterfactual([(row, result)], versions)
        self.assertEqual(report["leaf"]["counts"]["hold"], 1)
        self.assertEqual(report["tree"]["counts"]["hold"], 3)
        self.assertEqual(report["tree"]["counts"]["good_held"], 1)
        self.assertEqual(report["tree"]["counts"]["bad_held"], 1)
        self.assertEqual(report["tree"]["counts"]["good"], 1)
        self.assertEqual(report["tree"]["counts"]["probes"], 8)


if __name__ == "__main__":
    unittest.main()
