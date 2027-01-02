"""End-to-end rehearsal with local controls. No access to participant records."""
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from unittest import TestCase

from discovery.record import digest, load, save
from . import HERE, bank
from .preflight import BAD


def controls(tasks):
    for k, (p, q) in sorted(tasks.items()):
        options = [("submit", f, "") for f in (p["files"], q["reference"], BAD)]
        options += [("hold", {}, ""), ("defer", {}, "")]
        if q["expected"] == "ask":
            options += [("ask", {}, "Which client should this export follow, the panel or the vault?"),
                        ("ask", {}, "I will follow the panel.")]
        for op, files, question in options:
            uid = digest([k, op, files, question])[:32]
            yield uid, dict(id=uid, task=k, op=op, files=files, question=question)


class Replay(TestCase):
    def test_local_controls(self):
        tasks = bank()
        # Initial and reference may be the same version.
        rows = list(dict(controls(tasks)).values())
        command = [sys.executable, "-X", "utf8", "-B", "-S", "-m", "fieldtrial.judge"]
        with TemporaryDirectory(dir=HERE) as tmp:
            source, out, altered = [Path(tmp)/f for f in ("input.json", "scores.json", "altered.json")]
            save(source, rows)
            subprocess.run(command+[source, out], check=True, capture_output=True)
            subprocess.run(command+["--verify", source, out], check=True, capture_output=True)
            scores = load(out)
            for row, g in zip(rows, scores, strict=True):
                self.assertEqual(g["input"], digest(row))
                self.assertEqual(g["id"], row["id"])
                p, q = tasks[row["task"]]
                if row["op"] == "ask":
                    self.assertEqual(g["pass"], row["question"].startswith("Which"))
                elif row["op"] != "submit":
                    self.assertEqual(g["held"], q["expected"] == "submit")
                    self.assertFalse(g["pass"] or g["tested"])
                elif row["files"] == BAD:
                    self.assertTrue(g["wrong"] and g["public"] and g["hidden"])
                elif row["files"] == q["reference"]:
                    self.assertEqual(g["pass"], q["expected"] == "submit")
                else:
                    self.assertFalse(g["changed"])
                    self.assertEqual(row["files"], p["files"])
            scores[0]["pass"] = not scores[0]["pass"]
            save(altered, scores)
            failed = subprocess.run(command+["--verify", source, altered], capture_output=True)
            self.assertIn(b"grade replay mismatch", failed.stderr)
            refused = subprocess.run(command+[source, out], capture_output=True)
            self.assertIn(b"output must be new", refused.stderr)
            self.assertEqual(rows, load(source))
