"""Export the exact Git blobs used in the study. Normal replay needs no Git checkout."""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path

BASE = "16186903265e477d33e981a64cf4186a8366e550"
QUEUE = "5cf449ce252db033c966b48bde5b480be4d45fac"
STEP = "8f1357a24a2b42f9c2b75fed0aa35f5fdd61f2f0"
NOTICE = "405c6466cf0eb2cc0e0657ece245f9b106cbe503"
DOCS = "6532acf508197572a132ea65777713a706eb143f"
ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent
BLOBS = HERE / "snapshots.json"
REPAIRS = {"queue": QUEUE, "step": STEP, "notice": NOTICE, "docs": DOCS}
CARDS = ["flashcards-model.js", "quiz-model.js"]
TASKS = {
    "pilot": ["whiteboard.cjs"],
    "race": ["composer-prediction.js"],
    "search": ["chat-search.js"],
    "queue": ["conversation-turn.js", "chat-attachments.cjs"],
    "rounds": CARDS,
    "import": CARDS,
    "merge": ["conversation-sync.js"],
    "anchors": ["page-edits.js"],
    "recall": ["composer-history.js"],
    "step": ["step-inputs.cjs"],
    "notice": ["protocol-lines.cjs"],
    "docs": ["conversation-sync.js"],
    "quiz": CARDS,
}


def export() -> str:
    def git(*args: str) -> str:
        output = subprocess.check_output(
            ["git", "-c", "safe.directory=" + ROOT.as_posix(), *args], cwd=ROOT
        )
        return output.decode("utf8")

    tree: dict[str, dict[str, str]] = {}
    for name, files in TASKS.items():
        for version in [REPAIRS[name] + "^", REPAIRS[name]] if name in REPAIRS else [BASE]:
            commit = git("rev-parse", version).strip()
            for key in files:
                path = ("desktop/" if key.endswith(".cjs") else "renderer/") + key
                tree.setdefault(commit, {})[path] = git("show", commit + ":" + path)
    return json.dumps(tree, ensure_ascii=False, sort_keys=True, indent=2) + "\n"


def snapshot(name: str, *, solved: bool = False) -> dict[str, str]:
    source = json.loads(BLOBS.read_text("utf8"))
    before = {
        "queue": "1d610e8d07805b9a460abd68525d4a7425f4dce4",
        "step": QUEUE,
        "notice": "a87efb433dcd32b4d4c8dccb818d9394d6b0e602",
        "docs": "f7714d9b00b054cb6042a320fcb5818fa94e2c79",
    }
    commit = REPAIRS[name] if solved else before.get(name, BASE)
    return {
        key: source[commit][("desktop/" if key.endswith(".cjs") else "renderer/") + key]
        for key in TASKS[name]
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--create", action="store_true")
    args = p.parse_args()
    blob = export()
    if args.create:
        with BLOBS.open("x", encoding="utf8", newline="\n") as f:
            f.write(blob)
    if BLOBS.read_text("utf8") != blob:
        raise ValueError("different snapshots")
    for t in TASKS:
        print(t, *map(len, snapshot(t).values()))
