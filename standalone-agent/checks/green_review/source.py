"""Test sources from exact releases. Read Git objects only for optional provenance checks."""
from __future__ import annotations

import argparse
from functools import lru_cache
import json
from pathlib import Path
import subprocess

from checks.engineering.ledger import text_hash, write_json, check
from checks.responsibility.sources import BASE, ROOT, VERSIONS, snapshot, git
from discovery.record import digest
from engineering.runner import Data

HERE = Path(__file__).resolve().parent
SOURCES = HERE / "originals.json"
RELEASES = {
    "yaml": ("eemeli/yaml", "v2.9.1", "1440ecd3d1bff41e4ac399f8f6839e810328bd16", "dist"),
    "commander": ("tj/commander.js", "v15.1.0", "a5a7dc084d4d2b7932e85ca049c5204e50a2c721", "lib"),
    "diff": ("kpdecker/jsdiff", "8.0.4", "dd2f99497703a1540b2ae406b51c49b74b5fc1a1", "libcjs"),
}
SNIPS = {
    "whiteboard": ("whiteboard.test.cjs", 10, 18),
    "choice": ("cli-capabilities.test.cjs", 77, 89),
    "theme": ("system-navigation.test.cjs", 211, 215),
    "window": ("system-navigation.test.cjs", 220, 223),
    "backup": ("portable-backup.test.cjs", 38, 42),
    "storage": ("storage.cjs", 132, 140),
}
TESTS = {
    "yaml": {
        "source": ("tests/_utils.ts",),
        "comments": ("tests/doc/comments.ts", 318, 609),
        "lines": ("tests/line-counter.ts",),
        "reviver": ("tests/doc/parse.ts", 758, 930),
        "number": ("tests/doc/stringify.ts", 30, 122),
    },
    "commander": {
        "helper": ("tests/testHelpers.js",),
        "similar": ("tests/help.suggestion.test.js",),
        **{
            n: ("tests/argument." + n + ".test.js",)
            for n in ("variadic", "chain", "required", "custom-processing", "choices")
        },
    },
    "diff": {
        "reverse": ("test/patch/reverse.js",),
        "endings": ("test/patch/line-endings.js",),
    },
}


def release_root(name: str) -> Path:
    return HERE.parents[1] / "runs" / "upstream-green" / name


def read_upstream(name: str, ref: str, path: str) -> str:
    root = release_root(name)
    return (
        subprocess.check_output(
            ["git", "-c", "safe.directory=" + root.as_posix(), "show", ref + ":" + path], cwd=root
        )
        .decode("utf8")
        .replace("\r\n", "\n")
    )


def package_root(name: str) -> Path:
    # The optional portable bundle ships the corresponding release modules.
    for root in (HERE, ROOT):
        choice = root / "node_modules" / name
        if (choice / "package.json").exists():
            return choice
    raise ValueError("missing locked package " + name)


def signatures(name: str) -> dict[str, str]:
    prefix = RELEASES[name][3]
    root = package_root(name)
    check(
        json.loads((root / "package.json").read_bytes())["version"] == VERSIONS[name],
        "different package",
    )
    return {
        p.relative_to(root / prefix).as_posix(): text_hash(p)
        for p in sorted((root / prefix).rglob("*.js"))
    }


def excerpt(path: str, src: str, bounds: tuple) -> Data:
    lines = src.splitlines(keepends=True)
    lo, hi = bounds or (1, len(lines))
    check(0 < lo <= hi <= len(lines), "incorrect range")
    return {
        "path": path,
        "first": lo,
        "last": hi,
        "full": not bounds,
        "source": "".join(lines[lo - 1 : hi]),
    }


def export() -> Data:
    out = {"CogniX": {"rev": BASE, "tests": {}}}
    for key, (f, start, end) in SNIPS.items():
        path = "desktop/" + f
        out["CogniX"]["tests"][key] = excerpt(path, git(BASE, path), (start, end))
    for name, (repository, tag, rev, subdir) in RELEASES.items():
        lib = snapshot()["packages"][name]
        check(
            lib["license"].strip() == read_upstream(name, rev, "LICENSE").strip(),
            "license drift " + name,
        )
        examples = {
            k: excerpt(path, read_upstream(name, rev, path), tuple(rest))
            for k, (path, *rest) in TESTS[name].items()
        }
        out[name] = {
            "origin": "https://github.com/" + repository,
            "tag": tag,
            "rev": rev,
            "folder": subdir,
            "tests": examples,
            "files": signatures(name),
            "license": lib["license"],
        }
    return out


@lru_cache(None)
def archive() -> Data:
    return json.loads(SOURCES.read_bytes())


def test(key: str) -> str:
    rows = [group["tests"][key]["source"] for group in archive().values() if key in group["tests"]]
    check(len(rows) == 1, "missing test " + key)
    return rows[0]


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--export", action="store_true")
    args = p.parse_args()
    data = export()
    if args.export:
        write_json(SOURCES, data)
    check(archive() == data, "source or version drift")
    print(digest(data), [(k, len(g["tests"]), len(g.get("files", {}))) for k, g in data.items()])
