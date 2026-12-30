"""Reproduce only the original Git lines used in the supplemental compatibility review."""

from __future__ import annotations

import argparse
from functools import lru_cache
import json
from pathlib import Path
import subprocess

from checks.engineering.origins import BASE, QUEUE, ROOT
from checks.engineering.ledger import write_json
from engineering.runner import Data

HERE = Path(__file__).resolve().parent
SNAP = HERE / "repository.json"
# Commit, filename, inclusive 1-based range. Whole functions are contiguous
# original lines, including the register-and-call wrapper in each test.
SPANS = {
    "composer": ("codex-prediction", 117, 128),
    "keyboard": ("codex-prediction", 130, 152),
    "input_method": ("codex-prediction", 154, 176),
    "history_setup": ("composer-history", 8, 28),
    "old_repeats": ("composer-history", 30, 47),
    "draft_scopes": ("composer-history", 49, 70),
    "literal": ("chat-search", 11, 15),
    "versions": ("chat-search", 17, 32),
    "project_filter": ("chat-search", 34, 47),
    "topic": ("chat-search", 49, 60),
    "sparse": ("chat-search", 62, 78),
    "positions": ("projects", 225, 231),
    "projection": ("vault-renderer", 8, 26),
    "suggestions": ("library", 80, 88),
    "quiz_choices": ("library", 121, 123),
    "cards_message": ("library", 105, 106),
    "quiz_message": ("library", 128, 128),
    "delivery": ("shared-conversations", 236, 254),
    "committed_files": ("shared-conversations", 327, 335),
    "event_label": ("step-rpc", 77, 80),
    "turn_setup": ("conversation-turn", 8, 15),
    "reopen": ("conversation-turn", 17, 62),
    "followup": ("conversation-turn", 64, 86),
}
MODULES = {
    "turn": (BASE, "renderer/conversation-turn.js"),
    "conversation": (BASE, "renderer/conversation.js"),
    "queue_helpers": (QUEUE, "renderer/conversation.js"),
    "projection_helper": (BASE, "renderer/vault-state.js"),
    "study": (BASE, "desktop/study.cjs"),
}


@lru_cache(None)
def git(commit: str, source: str) -> str:
    return subprocess.check_output(
        ["git", "-c", "safe.directory=" + ROOT.as_posix(), "show", commit + ":" + source], cwd=ROOT
    ).decode("utf8")


def export() -> Data:
    out = {}
    for key, (name, i, j) in SPANS.items():
        version = QUEUE if name == "conversation-turn" else BASE
        file = "desktop/" + name + ".test.cjs"
        lines = git(version, file).splitlines(keepends=True)
        if j > len(lines):
            raise ValueError(key)
        out[key] = {
            "commit": version,
            "path": file,
            "first": i,
            "last": j,
            "source": "".join(lines[i - 1 : j]),
        }
    for key, (version, file) in MODULES.items():
        out[key] = {"commit": version, "path": file, "source": git(version, file)}
    return out


@lru_cache(None)
def sources() -> dict[str, str]:
    return {k: v["source"] for k, v in json.loads(SNAP.read_bytes()).items()}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--create", action="store_true")
    a = parser.parse_args()
    originals = export()
    if a.create:
        write_json(SNAP, originals)
    if json.loads(SNAP.read_bytes()) != originals:
        raise ValueError("repository excerpts differ")
    print(len(SPANS), "excerpts", len(MODULES), "modules")
