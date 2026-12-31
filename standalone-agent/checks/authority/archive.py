"""Extract user-owned source slices and the licensed, read-only JSONC runtime."""
from __future__ import annotations
import argparse
from functools import lru_cache
from pathlib import Path
import re

from checks.engineering.ledger import check
from checks.engineering_review.source import git
from checks.green_review.compatibility import publish_or_check
from decision_agent.model import parse_json
from discovery.record import digest

HERE = Path(__file__).resolve().parent
HOME = HERE.parents[1]
FILE = HERE / "sources.json"
BEFORE = "40a513a5e936115ac6b7af0f18f0d0746779c04b"
CURRENT = "8a102261af1daf1838a6e07b5ed7fc308b02bc9f"
SECTIONS = {
    "before": (BEFORE, "provider-runtime", "function writeProfile("),
    "write": (CURRENT, "provider-runtime", "function writeProfileText("),
    "route": (CURRENT, "provider-runtime", "function writeRoutingSettings("),
    "config": (CURRENT, "cli-extensions-catalog", "function parseConfig("),
    "extension": (CURRENT, "cli-extensions", "async function changeFile("),
}


def export():
    root = HOME.parent / "node_modules" / "jsonc-parser"
    lock = parse_json(git(CURRENT, "package-lock.json"))["packages"]["node_modules/jsonc-parser"]
    check(
        lock["version"]
        == parse_json((root / "package.json").read_text("utf8"))["version"]
        == "3.3.1",
        "wrong library",
    )
    modules = {
        p.relative_to(root / "lib" / "umd").as_posix(): p.read_text("utf8")
        for p in sorted((root / "lib" / "umd").rglob("*.js"))
    }
    data = {
        "license": (root / "LICENSE.md").read_text("utf8"),
        "package": "jsonc-parser",
        "version": lock["version"],
        "integrity": lock["integrity"],
        "modules": modules,
        "files": {},
    }
    for key, (commit, file, token) in SECTIONS.items():
        path = "desktop/" + file + ".cjs"
        full = git(commit, path)
        start = full.index(token)
        end = full.index("\n}", start) + 2
        data["files"][key] = {
            "path": path,
            "commit": commit,
            "hash": digest(full),
            "code": full[start:end],
            "line": full[:start].count("\n") + 1,
        }
    return data


@lru_cache(None)
def sources():
    return parse_json(FILE.read_text("utf8"))


@lru_cache(None)
def library():
    out = {}
    for key, s in sources()["modules"].items():

        def relative(m):
            return "require('" + ("impl/" if key.startswith("impl/") else "") + m[1] + ".js')"

        out[key] = re.sub(r'require\("\./([\w/-]+)"\)', relative, s)
    return out


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    publish_or_check(FILE, export(), p.parse_args().create)
