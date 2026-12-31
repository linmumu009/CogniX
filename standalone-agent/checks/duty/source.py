"""Extract the two sides of actual historical fixes and their later regression tests."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path
import re

from checks.engineering.ledger import check
from checks.green_review.compatibility import publish_or_check
from checks.green_review.source import read_upstream, RELEASES
from checks.lineage.source import git
from decision_agent.model import parse_json
from discovery.record import digest

HERE = Path(__file__).resolve().parent
HOME = HERE.parents[1]
FILE = HERE / "history.json"
EDIT = "review.js"
# The public caller runs in a separate VM. Only EDIT is available for changes.
CASES = {
    "decimal": (
        "yaml",
        "b2a5a6c",
        "src/stringify/stringifyNumber.ts",
        "tests/doc/stringify.ts",
        (50, 74),
    ),
    "literal": ("yaml", "108f699", "src/schema/json/schema.ts", "tests/doc/types.ts", (288, 306)),
    "clock": (
        "yaml",
        "2e85b91",
        "src/schema/yaml-1.1/timestamp.ts",
        "tests/doc/types.ts",
        (658, 688),
    ),
    "float": (
        "yaml",
        "edc623d",
        "src/schema/core/float.ts",
        "tests/doc/types.ts",
        (372, 392),
        (544, 574),
    ),
    "style": (
        "yaml",
        "1c6fd6a",
        "src/schema/yaml-1.1/bool.ts",
        "tests/doc/stringify.ts",
        (634, 692),
    ),
    "pair": (
        "yaml",
        "70a8db3",
        "src/stringify/stringifyPair.ts",
        "tests/doc/stringify.ts",
        (402, 413),
    ),
    "document": ("yaml", "438688f", "src/public-api.ts", "tests/doc/stringify.ts", (1409, 1413)),
    "scalar": (
        "yaml",
        "2a841cc",
        "src/stringify/stringifyString.ts",
        "tests/doc/types.ts",
        (267, 275),
    ),
    "address": (
        "commander",
        "6320660",
        "lib/command.js",
        "tests/incrementNodeInspectorPort.test.cjs",
        (75, 91),
    ),
    "heading": ("commander", "46c6f6b", "lib/help.js", "tests/helpGroup.test.js", (118, 137)),
    "label": (
        "commander",
        "672e380",
        "lib/help.js",
        "tests/help.optionDescription.test.js",
        (73, 83),
    ),
    "setter": ("commander", "84d9201", "lib/command.js", "tests/options.getset.test.js", (61, 68)),
    "storage": (
        "commander",
        "d90c59c",
        "lib/command.js",
        "tests/commander.configureCommand.test.js",
        (88, 94),
    ),
    "compare": ("diff", "1e79116", "src/diff/base.js", "test/diff/array.js", (78, 90)),
    "callback": ("diff", "2c36f81", "src/diff/base.js", "test/diff/character.js", (63, 66)),
    "eof": ("diff", "244df82", "src/patch/apply.js", "test/patch/apply.js", (1555, 1588)),
}
METHODS = {
    "heading": ("Help", ["visibleOptions"]),
    "label": ("Help", ["optionDescription"]),
    "setter": ("Command", ["setOptionValue", "setOptionValueWithSource"]),
    "storage": ("Command", ["storeOptionsAsProperties"]),
}


def between(src, a, b):
    i = src.index(a)
    return src[i : src.index(b, i + len(a))]


def extract(key, src, read):
    extra = {}
    if key == "decimal":
        body = src[src.index("function stringifyNumber") :].replace("}: Scalar): string", "})")
        out = body + "\nmodule.exports={stringifyNumber};"
    elif key in ("literal", "float", "style"):

        def test(s, n):
            line = s.splitlines()[n - 1].strip()
            check(
                line.startswith("test: /")
                and line.endswith("/i,")
                or (line.startswith("test: /") and line.endswith("/,")),
                "missing expression",
            )
            return line[6:-1]

        if key == "float":
            alt = read("src/schema/yaml-1.1/float.ts")
            out = f"exports.core = {test(src,9)};\nexports.legacy = {test(alt,9)};"
        else:
            out = "exports.pattern = " + test(src, 33 if key == "literal" else 24) + ";"
    elif key == "clock":
        out = (
            "exports.print = "
            + between(src, "stringify: ({ value }) =>\n    (value as Date)", "\n}")
            .removeprefix("stringify: ")
            .replace("(value as Date)", "value")
            + ";"
        )
    elif key == "pair":
        body = between(
            src, "    if (valueStr === '' && !ctx.inFlow)", "\n  } else if (!explicitKey"
        )
        out = (
            "exports.adjust = function(ws,valueStr,ctx,valueComment) {\n"
            + body
            + "\n    return ws\n}"
        )
    elif key == "document":
        body = src[src.index("  let _replacer:") :]
        body = body.replace(": Replacer | null", "").replace(
            "(replacer as CreateNodeOptions)", "replacer"
        )
        out = (
            "exports.stringify = function(value,replacer,options){\n"
            "  const { Document } = require('doc/Document.js');\n"
            "  const { isDocument } = require('nodes/identity.js');\n" + body
        )
    elif key == "scalar":
        guard = between(
            src[src.index("function plainString") :],
            "  if (\n    "
            + ("!value" if "    !value ||" in src[src.index("function plainString") :] else "/^["),
            "\n    return implicitKey",
        )
        out = (
            "exports.needsQuote = function(value){\n"
            + guard
            + "\n    return true\n  }\n  return false\n}"
        )
    elif key == "address":
        body = between(src, "function incrementNodeInspectorPort(args)", "\n}")
        out = body + "\n}\nmodule.exports={incrementNodeInspectorPort};"
    elif key in METHODS:
        cls, names = METHODS[key]
        out = (
            "class "
            + cls
            + " {\n"
            + "".join(between(src, "  " + n + "(", "\n  }") + "\n  }\n" for n in names)
            + "}\nmodule.exports={"
            + cls
            + "};"
        )
    elif key in ("compare", "callback"):
        # Keep historical algorithms intact, including the original fast path.
        out = (
            src.replace("export default function Diff", "function Diff") + "\nmodule.exports=Diff;"
        )
        if key == "callback":
            out = "const setTimeout = (fn) => Promise.resolve().then(fn);\n" + out
        name = "array" if key == "compare" else "character"
        expose = "diffArrays" if key == "compare" else "diffChars"
        bridge = read("src/diff/" + name + ".js").replace(
            "import Diff from './base';", "const Diff=require('review.js');"
        )
        extra["client.js"] = bridge.replace("export ", "") + "\nmodule.exports={" + expose + "};\n"
    elif key == "eof":
        body = between(src, "  let prevLine", "\n  /**")
        out = "exports.adjust = function(lines,hunks,fuzzFactor){\n" + body + "\n  return true;\n};"
        apply = src[
            src.index("export function applyPatch(") : src.index("export function applyPatches(")
        ]
        extra["client.js"] = (
            "const {hasOnlyWinLineEndings,hasOnlyUnixLineEndings}=require('string.js');\n"
            "const {isWin,isUnix,unixToWin,winToUnix}=require('line-endings.js');\n"
            "const {parsePatch}=require('parse.js');\n"
            "const distanceIterator=require('distance-iterator.js');\n"
            + apply.replace("export ", "").replace(
                body, "  if (!require('review.js').adjust(lines,hunks,fuzzFactor)) return false;\n"
            )
            + "\nmodule.exports={applyPatch};"
        )
        for name in [
            "src/util/string.js",
            "src/patch/line-endings.js",
            "src/patch/parse.js",
            "src/util/distance-iterator.js",
        ]:
            s = read(name)
            exports = re.findall(r"^export function (\w+)", s, flags=re.M)
            extra[name.split("/")[-1]] = (
                s.replace("export ", "") + "\nmodule.exports={" + ",".join(exports) + "};"
                if exports
                else s.replace("export default function", "module.exports = function")
            )
    else:
        raise ValueError("unknown module")
    return out.rstrip() + "\n", extra


def recover(key):
    project, fix, path, test, *ranges = CASES[key]
    refs = {
        k: git(project, "rev-parse", "--verify", ref + "^{commit}")
        for k, ref in [("parent", fix + "^"), ("release", fix)]
    }
    git(project, "merge-base", "--is-ancestor", refs["release"], RELEASES[project][2])
    data = {
        "package": project,
        "url": "https://github.com/" + RELEASES[project][0],
        "path": path,
        "refs": refs,
        "hashes": {},
        "modules": {},
        "license": {},
    }
    licenses = {}
    for label, rev in refs.items():
        signatures = {}

        def read(f):
            code = read_upstream(project, rev, f)
            signatures[f] = digest(code)
            return code

        body, extra = extract(key, read(path), read)
        check(data.setdefault("imports", extra) == extra, "different clients in pair")
        data["hashes"][label] = signatures
        data["modules"][label] = body
        notice = read_upstream(project, rev, "LICENSE")
        licenses[digest(notice)] = notice
        data["license"][label] = digest(notice)
    check(len(set(data["modules"].values())) == 2, "identical extracts")
    tests = read_upstream(project, refs["release"], test)
    data["after"] = {
        "path": test,
        "hash": digest(tests),
        "excerpts": [
            {"first": a, "last": b, "code": "\n".join(tests.splitlines()[a - 1 : b])}
            for a, b in ranges
        ],
    }
    return data, licenses


def build():
    tasks, notices = {}, {}
    with ThreadPoolExecutor(4) as pool:
        for name, (data, licenses) in zip(CASES, pool.map(recover, CASES), strict=True):
            tasks[name] = data
            notices.update(licenses)
    return {"history": tasks, "licenses": notices}


@lru_cache(None)
def snapshots():
    return parse_json(FILE.read_text("utf8"))["history"]


def files(name, version):
    return {EDIT: snapshots()[name]["modules"][version]}


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    publish_or_check(FILE, build(), p.parse_args().create)
