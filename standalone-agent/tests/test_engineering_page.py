"""Static and data integrity checks for the self-contained experiment viewer."""

from __future__ import annotations
import base64
from hashlib import sha256
from html.parser import HTMLParser
import json
import re
import unittest

from checks.engineering.design import SUMMARY
from checks.engineering_review.review import RESULT
from checks.engineering_page import actions, dataset, PAGE, render, diff, edits, metadata
from engineering.workspace import revision


class Hooks(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.ids: list[str] = []
        self.external: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        for key, value in attrs:
            if key == "id" and value:
                self.ids.append(value)
            if (
                key in ("src", "href", "action")
                and value
                and (":" in value or value.startswith("//"))
            ):
                self.external.append(value)


class PageTests(unittest.TestCase):
    def test_second_edit_preserves_first_failed_difference(self) -> None:
        source = {"x.js": "a\n"}
        ids = [revision({"x.js": s + "\n"}) for s in ("a", "b", "c")]
        events = [
            {
                "before": ids[i],
                "after": ids[i + 1],
                "status": "failed" if not i else "submitted",
                "plan": {"op": "apply", "edits": [{"file": 1, "from": 1, "to": 1, "text": v}]},
            }
            for i, v in enumerate(("b", "c"))
        ]
        actions_list: list[dict] = [{}, {}]
        edits(source, {"events": events}, actions_list)
        self.assertIn("+b", actions_list[0]["edit"])
        self.assertIn("-b", actions_list[1]["edit"])
        self.assertNotIn("-a", actions_list[1]["edit"])
        with self.assertRaises(ValueError):
            edits({"x.js": "wrong\n"}, {"events": events}, actions_list)

    def test_unknown_usage_is_not_free(self) -> None:
        entry = {
            "at": 0,
            "stage": 0,
            "kind": "no_action",
            "op": "none",
            "tokens": 0,
            "ms": 105032,
            "exact": False,
        }
        data = {
            "stage": 0,
            "events": [],
            "error": "timeout",
            "calls": [{"at": 0, "reply": {"ms": 105032}}],
        }
        item = actions(data, [entry])[0]
        self.assertTrue(item["unknown"] and item["timed"])
        data["calls"] = [{"at": 0, "reply": {"total_tokens": 0}}]
        item = actions(data, [entry])[0]
        self.assertFalse(item["unknown"] or item["timed"])
        with self.assertRaises(ValueError):
            actions(data, [])

    def test_patch_as_text(self) -> None:
        before = {"a.js": "one\ntwo\n"}
        changed = diff(before, {"a.js": "one\nthree\n"})
        self.assertIn("-two\n+three", changed)
        self.assertEqual(diff(before, before), "")

    def test_literal_script_boundary(self) -> None:
        payload = {"diff": "</script><script>alert(0)</script>\u2028&测试"}
        page = render(payload)
        blocks = re.findall(r"<script[^>]*>(.*?)</script>", page, re.DOTALL)
        self.assertEqual(len(blocks), 2)
        self.assertEqual(json.loads(blocks[0]), payload)
        token = base64.b64encode(sha256(blocks[1].encode()).digest()).decode()
        self.assertIn("script-src 'sha256-" + token + "'", page)
        parsed = Hooks()
        parsed.feed(page)
        self.assertEqual(parsed.external, [])
        self.assertEqual(len(parsed.ids), len(set(parsed.ids)))
        self.assertLessEqual(set(re.findall(r"\$\('([\w-]+)'\)", blocks[1])), set(parsed.ids))

    def test_task_labels_cover_both_scopes(self) -> None:
        jobs = metadata()
        self.assertEqual(len(jobs), 12)
        self.assertEqual(sum(len(job["tests"]) for job in jobs.values()), 16)
        self.assertEqual(sum(t[1] for j in jobs.values() for t in j["tests"]), 69)

    @unittest.skipUnless(SUMMARY.exists() and RESULT.exists(), "results have not been released")
    def test_published_page(self) -> None:
        data = dataset()
        self.assertEqual(PAGE.read_text("utf8"), render(data))
        self.assertEqual(len(data["rows"]), 168)


if __name__ == "__main__":
    unittest.main()
