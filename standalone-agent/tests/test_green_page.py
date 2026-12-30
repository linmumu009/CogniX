"""The report never treats recorded code as markup or as browser script."""

from __future__ import annotations

import base64
from hashlib import sha256
from html.parser import HTMLParser
import json
import unittest

from checks.green_review.page import difference, literal, render, task
from checks.responsibility.corpus import ALL


class ScriptData(HTMLParser):
    def __init__(self):
        super().__init__()
        self.active = False
        self.blocks = []
        self.tags = []

    def handle_starttag(self, tag, attrs):
        self.tags.append(tag)
        if tag == "script":
            self.active = True
            self.blocks.append("")

    def handle_endtag(self, tag):
        if tag == "script":
            self.active = False

    def handle_data(self, data):
        if self.active:
            self.blocks[-1] += data


class Page(unittest.TestCase):
    def test_inline_records_are_text_only_and_script_is_bound(self):
        obj = {
            "quote": "</script><em>test</em><script>const x=2;</script> & < > 中文\n",
            "string": "\u2028\u2029",
            "program": 'return \'{"name":"test"}\'',
        }
        raw = render(obj)
        parts = ScriptData()
        parts.feed(raw)
        parts.close()
        self.assertEqual(len(parts.blocks), 2)
        self.assertEqual(json.loads(parts.blocks[0]), obj)
        self.assertNotIn("em", parts.tags)
        self.assertNotIn("<", literal(obj))
        self.assertNotIn("innerHTML", parts.blocks[1])
        self.assertNotIn("eval(", parts.blocks[1])
        self.assertNotIn("unsafe-eval", raw)
        key = base64.b64encode(sha256(parts.blocks[1].encode()).digest()).decode()
        self.assertIn("script-src 'sha256-" + key + "'", raw)

    def test_refuse_private_local_paths(self):
        with self.assertRaises(ValueError):
            render({"path": "c:/users/someone/file"})

    def test_differences_are_not_source_replacements(self):
        base = {"x.js": "one\ntwo\n", "y.js": "ignored"}
        self.assertEqual(difference(base, base), "")
        out = difference(base, {**base, "x.js": "one\nthree\n"})
        self.assertIn("-two\n+three", out)
        self.assertNotIn("y.js", out)

    def test_explainer_preserves_all_check_groups(self):
        for name in ALL:
            t = task(name)
            self.assertTrue(t["base"] and t["public"] and t["hidden"] and t["title"])
            self.assertEqual(len(t["fixed"]), 4)
            self.assertEqual(len(t["extra"]), 0 if name in ("queue", "step", "rounds") else 3)


if __name__ == "__main__":
    unittest.main()
