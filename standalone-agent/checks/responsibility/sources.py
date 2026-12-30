"""Export read-only module sources, package notices and caller excerpts, independently of sampling."""

from __future__ import annotations
import argparse
from functools import lru_cache
import json
from pathlib import Path

from checks.engineering.origins import ROOT, QUEUE
from checks.engineering_review.source import git
from checks.engineering.ledger import check, write_json
from engineering.runner import Data

HERE = Path(__file__).resolve().parent
SNAP = HERE / "sources.json"
BASE = "f441a838815dd54694becc4dd803672c9423b969"
MODULES = {
    "owners": ["desktop/chat-attachments.cjs"],
    "choice": ["desktop/choice-questions.cjs"],
    "marks": ["desktop/whiteboard.cjs"],
    "zoom": ["desktop/appearance.cjs", "desktop/local-fonts.cjs"],
    "history": ["renderer/composer-history.js"],
    "completion": ["renderer/composer-prediction.js"],
    "notes": ["renderer/page-edits.js"],
    "windows": ["renderer/conversation-sync.js"],
    "lines": ["yaml/dist/parse/line-counter.js"],
    "reviver": ["yaml/dist/doc/applyReviver.js"],
    "comments": ["yaml/dist/stringify/stringifyComment.js"],
    "number": ["yaml/dist/stringify/stringifyNumber.js"],
    "argument": ["commander/lib/argument.js", "commander/lib/error.js"],
    "similar": ["commander/lib/suggestSimilar.js"],
    "reverse": ["diff/libcjs/patch/reverse.js"],
    "endings": ["diff/libcjs/patch/line-endings.js"],
}
CALLERS = {
    "owners": ("desktop/storage.cjs", 133, 138),
    "choice": ("desktop/zcode-turn.cjs", 12, 14),
    "marks": ("desktop/backup-catalog.cjs", 73, 73),
    "zoom": ("desktop/system-navigation.cjs", 126, 126),
    "history": ("renderer/app.js", 731, 737),
    "completion": ("renderer/app.js", 2057, 2066),
    "notes": ("renderer/projects.js", 281, 287),
    "windows": ("renderer/app.js", 136, 145),
    "lines": ("yaml/dist/errors.js", 25, 30),
    "reviver": ("yaml/dist/doc/Document.js", 305, 308),
    "comments": ("yaml/dist/stringify/stringifyCollection.js", 36, 39),
    "number": ("yaml/dist/schema/core/float.js", 24, 28),
    "argument": ("commander/lib/help.js", 167, 171),
    "similar": ("commander/lib/command.js", 2141, 2147),
    "reverse": ("diff/libcjs/index.js", 52, 52),
    "endings": ("diff/libcjs/patch/apply.js", 51, 56),
    "queue": ("desktop/shared-conversations.cjs", 16, 29),
    "rounds": ("renderer/flashcards.js", 112, 118),
}
VERSIONS = {"yaml": "2.9.1", "commander": "15.1.0", "diff": "8.0.4"}


def read(path: str, commit: str = BASE) -> str:
    if path.split("/")[0] in VERSIONS:
        return (ROOT / "node_modules" / path).read_text("utf8")
    return git(commit, path).replace("\r\n", "\n")


def export() -> Data:
    lock = json.loads((ROOT / "package-lock.json").read_bytes())["packages"]
    packages = {}
    for key, version in VERSIONS.items():
        entry = lock["node_modules/" + key]
        check(
            entry["version"] == version == json.loads(read(key + "/package.json"))["version"],
            "package changed",
        )
        packages[key] = {
            "version": version,
            "integrity": entry["integrity"],
            "license": read(key + "/LICENSE"),
        }
    modules = {k: {p: read(p) for p in paths} for k, paths in MODULES.items()}
    # Include only the portable font normalizer, not the platform discovery commands.
    name = "desktop/local-fonts.cjs"
    modules["zoom"][name] = "".join(modules["zoom"][name].splitlines(keepends=True)[7:10])
    callers = {}
    for k, (name, first, last) in CALLERS.items():
        lines = read(name, QUEUE if k == "queue" else BASE).splitlines()
        check(last <= len(lines), "short excerpt")
        callers[k] = {
            "name": name,
            "first": first,
            "last": last,
            "text": "\n".join(lines[first - 1 : last]),
        }
    return {
        "git": BASE,
        "queue": QUEUE,
        "packages": packages,
        "modules": modules,
        "callers": callers,
    }


@lru_cache(None)
def snapshot() -> Data:
    return json.loads(SNAP.read_bytes())


def project(name: str) -> str:
    if name not in MODULES:
        return "CogniX"
    key = MODULES[name][0].split("/")[0]
    return key if key in VERSIONS else "CogniX"


def caller(name: str) -> str:
    row = snapshot()["callers"].get(name)
    if not row:
        return ""
    return row["name"] + " (read-only excerpt):\n" + row["text"]


def modules(name: str) -> dict[str, str]:
    result = {}
    for path in MODULES[name]:
        file = path.rsplit("/", 1)[-1]
        s = snapshot()["modules"][name][path]
        if file == "local-fonts.cjs":
            s += "module.exports={fontName};\n"
        if path.startswith("commander/"):
            s = s.replace(
                "import { InvalidArgumentError } from './error.js';",
                "const { InvalidArgumentError }=require('./error.js');",
            )
            if file == "error.js":
                s = s.replace("Error.captureStackTrace(", "Error.captureStackTrace?.(")
            names = {
                "argument.js": "Argument,humanReadableArgName",
                "error.js": "CommanderError,InvalidArgumentError",
                "suggestSimilar.js": "suggestSimilar",
            }
            s = (
                "'use strict';\n"
                + s.replace("export ", "")
                + "\nmodule.exports={"
                + names[file]
                + "};\n"
            )
        result[file] = s
    return result


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    args = p.parse_args()
    data = export()
    notices = "\n\n".join(
        key + " " + row["version"] + "\n\n" + row["license"].rstrip()
        for key, row in sorted(data["packages"].items())
    ) + "\n"
    if args.create:
        write_json(SNAP, data)
        with (HERE / "THIRD-PARTY-NOTICES.txt").open("x", encoding="utf8", newline="\n") as f:
            f.write(notices)
    check(data == snapshot(), "source drift")
    check((HERE / "THIRD-PARTY-NOTICES.txt").read_text("utf8") == notices, "license drift")
    for k in MODULES:
        print(k, project(k), [*modules(k)])
