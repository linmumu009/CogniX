"""Recover public upstream snapshots. Optional for replay, required to create the archive."""
from __future__ import annotations
import argparse
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path
import subprocess
from checks.engineering.ledger import check
from checks.green_review.source import RELEASES, release_root, read_upstream
from checks.green_review.compatibility import publish_or_check
from decision_agent.model import parse_json
from discovery.record import digest

HERE = Path(__file__).resolve().parent
FILE = HERE / "snapshots.json"
# package, fix, earlier implementation, code and regression-test paths, original, new test lines
CASES = {
    "array": (
        "diff",
        "9e24284",
        "d5003de^",
        "src/diff/array.js",
        "test/diff/array.js",
        (7, 17),
        (18, 35),
    ),
    "json": (
        "diff",
        "c376585",
        "69c7f0a^",
        "src/diff/json.js",
        "test/diff/json.js",
        (141, 184),
        (186, 253),
    ),
    "word": (
        "diff",
        "7d113b6",
        "3da78c2^",
        "src/diff/word.js",
        "test/diff/word.js",
        (8, 33),
        (35, 61),
    ),
    "parse": (
        "diff",
        "323e8bb",
        "c8a9cc5^",
        "src/patch/parse.js",
        "test/patch/parse.js",
        (8, 47),
        (527, 545),
    ),
    "negative": (
        "commander",
        "a6bcd2e",
        "f6302de^",
        "lib/command.js",
        "tests/negatives.test.js",
        (9, 27),
        (19, 22),
    ),
    "source": (
        "commander",
        "1536d5b",
        "5a201ec^",
        "lib/command.js",
        "tests/options.optsWithGlobals.test.js",
        (71, 115),
        (117, 130),
    ),
    "output": (
        "commander",
        "68199e6",
        "5517d25^",
        "lib/command.js",
        "tests/command.configureOutput.test.js",
        (148, 166),
        (332, 341),
    ),
    "fold": (
        "yaml",
        "534d8ad",
        "46a816e^",
        "src/stringify/foldFlowLines.ts",
        "tests/doc/stringify.ts",
        (31, 42),
        (924, 929),
    ),
}
PRIOR_FOLD = "tests/doc/foldFlowLines.ts"
FILE_NAME = {k: k + ".js" for k in CASES}


def git(p, *args):
    root = release_root(p)
    return (
        subprocess.check_output(["git", "-c", "safe.directory=" + root.as_posix(), *args], cwd=root)
        .decode()
        .strip()
    )


def method(src, name):
    start = src.index("  " + name + "(")
    return src[start : src.index("\n  }\n", start) + 5] + "\n"


def command(k, src, old):
    if k == "output":
        return (
            "class Command {\n  constructor(name){this.name=name;this._outputConfiguration={};}\n"
            "  createCommand(name){return new Command(name);}\n"
            + method(src, "configureOutput")
            + ("" if old else method(src, "copyInheritedSettings"))
            + "}\nmodule.exports={Command};\n"
        )
    if k == "negative":
        block = "    const negativeNumberArg = () => false;\n"
        if not old:
            start = src.index("    const negativeNumberArg = ")
            block = src[start : src.index("\n    };", start) + 7] + "\n"
        return (
            "class Command {\n  constructor(parent=null,options=[]){this.parent=parent;this.options=options;}\n"
            + method(src, "_getCommandAndAncestors")
            + "  negativeNumberArg(arg){\n"
            + block
            + "    return negativeNumberArg(arg);\n  }\n}\nmodule.exports={Command};\n"
        )
    # The older module implemented optsWithGlobals inline. Include its real implementation.
    return (
        "class Command {\n  constructor(parent=null){this.parent=parent;this._optionValues={};this._optionValueSources={};}\n"
        "  opts(){return this._optionValues;}\n"
        + ("" if old else method(src, "_getCommandAndAncestors"))
        + "".join(
            method(src, n)
            for n in (
                "optsWithGlobals",
                "setOptionValue",
                "setOptionValueWithSource",
                "getOptionValueSource",
            )
        )
        + ("" if old else method(src, "getOptionValueSourceWithGlobals"))
        + "}\nmodule.exports={Command};\n"
    )


def module(k, src, old=False):
    if CASES[k][0] == "commander":
        return command(k, src, old)
    if k == "fold":
        s = src[: src.index("/**")] + src[src.index("/**\n * Tries") :]
        for ann in (
            ": string",
            ": number",
            ": FoldMode",
            ": FoldOptions",
            ": Record<number, boolean>",
        ):
            s = s.replace(ann, "")
        return (
            s.replace("export ", "")
            + "\nmodule.exports={foldFlowLines,FOLD_FLOW,FOLD_BLOCK,FOLD_QUOTED};\n"
        )
    if k == "word":
        s = src[
            src.index("const extendedWordChars") : src.index("export function diffWords(")
            if old
            else src.index("wordDiff.join =")
        ]
        s = s.replace("export const wordDiff = new Diff();", "const wordDiff = {};")
        return s.strip() + "\nmodule.exports={wordDiff};\n"
    if k == "parse":
        return src.replace("export function", "function") + "\nmodule.exports={parsePatch};\n"
    s = src.replace("import Diff from './base';", "const Diff=require('base.js');").replace(
        "export ", ""
    )
    if k == "array":
        return s + "\nmodule.exports={arrayDiff,diffArrays};\n"
    s = s.replace("import {lineDiff} from './line';", "const lineDiff=require('line.js');")
    if old:
        s = s.replace("function(value) {", "function(value, options) {", 1).replace(
            "this.options", "options"
        )
        s = s.replace("function(left, right) {", "function(left, right, options) {").replace(
            "right.replace(/,([\\r\\n])/g, '$1'));",
            "right.replace(/,([\\r\\n])/g, '$1'), options);",
        )
    return s + "\nmodule.exports={jsonDiff,canonicalize,diffJson};\n"


def extract(k):
    p, fix, earlier, path, test, bounds, extra = CASES[k]
    ref = {
        n: git(p, "rev-parse", "--verify", r + "^{commit}")
        for n, r in (("before", earlier), ("submitted", fix + "^"), ("corrected", fix))
    }
    for left, right in [("before", "submitted"), ("submitted", "corrected")]:
        git(p, "merge-base", "--is-ancestor", ref[left], ref[right])
    git(p, "merge-base", "--is-ancestor", ref["corrected"], RELEASES[p][2])
    data = {
        "project": p,
        "url": "https://github.com/" + RELEASES[p][0],
        "refs": ref,
        "path": path,
        "modules": {},
        "tests": {},
        "raw": {},
        "support": {},
    }
    licenses = {}
    for label, h in ref.items():
        contents = read_upstream(p, h, path)
        data["modules"][label] = module(k, contents, old=label == "before")
        data["raw"][label] = digest(contents)
        license_text = read_upstream(p, h, "LICENSE")
        licenses[digest(license_text)] = license_text
        data.setdefault("licenses", {})[label] = digest(license_text)
    for label, fn, (a, b) in [
        ("submitted", PRIOR_FOLD if k == "fold" else test, bounds),
        ("corrected", test, extra),
    ]:
        code = read_upstream(p, ref[label], fn)
        data["tests"][label] = {
            "path": fn,
            "start": a,
            "end": b,
            "raw": digest(code),
            "snippet": "\n".join(code.splitlines()[a - 1 : b]),
        }
    if k in ("json", "array"):
        base = read_upstream(p, ref["submitted"], "src/diff/base.js")
        data["support"]["base.js"] = (
            base.replace("export default function", "function") + "\nmodule.exports=Diff;\n"
        )
    if k == "json":
        line = read_upstream(p, ref["submitted"], "src/diff/line.js")
        line = line[line.index("export const lineDiff") : line.index("export function diffLines")]
        data["support"]["line.js"] = (
            "const Diff=require('base.js');\n"
            + line.replace("export ", "")
            + "\nmodule.exports=lineDiff;\n"
        )
    check(len(set(data["modules"].values())) == 3, "not distinct " + k)
    return data, licenses


def build():
    tasks = {}
    licenses = {}
    with ThreadPoolExecutor(3) as pool:
        for k, (info, license_set) in zip(CASES, pool.map(extract, CASES), strict=True):
            tasks[k] = info
            licenses.update(license_set)
    return {"tasks": tasks, "licenses": licenses}


@lru_cache(None)
def archive():
    return parse_json(FILE.read_text("utf8"))["tasks"]


def files(name, label):
    return {FILE_NAME[name]: archive()[name]["modules"][label]}


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    publish_or_check(FILE, build(), p.parse_args().create)
