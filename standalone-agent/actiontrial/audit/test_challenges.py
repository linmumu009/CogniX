"""Check hand-labelled examples against a second reading of the public rules only."""
import re
from unittest import TestCase

from discovery.record import digest, load
from .challenges import ROOT, cases, compare, rules


def matches(rule, value):
    kind = rule["type"]
    if kind == "object":
        return (type(value) is dict and set(value) == set(rule["required"]) and
                all(matches(rule["properties"][k], v) for k, v in value.items()))
    if kind == "string":
        return (type(value) is str and len(value) <= rule.get("maxLength", len(value)) and
                ("pattern" not in rule or re.search(rule["pattern"], value) is not None))
    if kind == "array":
        return (type(value) is list and len(value) <= rule["maxItems"] and
                all(matches(rule["items"], v) for v in value))
    return kind == "number" and type(value) in (int, float) and rule["minimum"] <= value <= rule["maximum"]


class ChallengeTests(TestCase):
    def test_public_examples(self):
        rows = cases()
        self.assertEqual(len({r["id"] for r in rows}), len(rows))
        self.assertEqual(len({(r["task"], digest(r["input"])) for r in rows}), len(rows))
        schema = load(ROOT / "inquiry/schema.json")

        def decide(k, obj):
            if k in schema:
                return matches(schema[k], obj)
            key = "bytes" if k == "h6" else "value"
            if type(obj) is not dict or set(obj) != {key}:
                return False
            value = obj[key]
            if key == "bytes":
                return type(value) in (int, float) and abs(value) <= 100000000
            return type(value) is not str or len(value.encode("utf-16-le")) <= 200

        result = compare(decide)
        self.assertEqual((result["n"], result["valid"]), (272, 104))
        for field in ("false_accept", "false_reject", "unresolved"):
            self.assertEqual(result[field], [])

    def test_strict_ending_revision(self):
        rows = cases()
        self.assertEqual(digest(rows[:267]), "f00552a24774be625c05f0dac1ee50791d332fce8c8d78ecda0066a81cc2ef5e")
        original = rules()
        swatch = original["schema"]["b2"]["properties"]["swatch"]
        current = swatch["pattern"]
        swatch["pattern"] = current.removesuffix(r"(?![\s\S])") + "$"
        self.assertEqual(digest(original), "a96e1e5b9f20053015e1e8a68f9d73d2f31c446ec69a972fa3da368c1de0d398")
        self.assertIsNotNone(re.search(swatch["pattern"], "#12345678\n"))
        self.assertIsNone(re.search(current, "#12345678\n"))

    def test_unresolved_is_never_a_rejection(self):
        def unknown(task, value):
            if value is None:
                raise ValueError("unavailable")
            return 0

        self.assertEqual(len(compare(unknown)["unresolved"]), 272)
        self.assertEqual(len(compare(lambda *_: False)["false_reject"]), 104)
        self.assertEqual(len(compare(lambda *_: True)["false_accept"]), 168)
