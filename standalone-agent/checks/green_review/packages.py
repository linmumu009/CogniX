"""Run representative upstream tests with the release's real internal callers in the VM."""

from __future__ import annotations

from functools import lru_cache
import posixpath
import re

from checks.engineering.ledger import check
from checks.responsibility.sources import MODULES, project
from responsibility.lab import Files, Change, worker
from .source import HERE, archive, package_root, signatures, test


def cjs(src: str) -> str:
    """Mechanical adaptation of the installed Command/Option/Help modules only."""

    def imp(m):
        what, where = m.groups()
        if where.startswith("node:"):
            return "const {" + what.strip("{} ") + "}=require('node-shims.js');"
        return "const " + what + "=require('" + where + "');"

    src = re.sub(r"^import (.+) from '([^']+)';", imp, src, flags=re.M)
    names = re.findall(r"^export (?:function|class) (\w+)", src, flags=re.M)
    return (
        "'use strict';\n"
        + re.sub(r"^export ", "", src, flags=re.M)
        + "\nmodule.exports={"
        + ",".join(names)
        + "};"
    )


def resolve(path: str, src: str) -> str:
    def fix(m):
        name = posixpath.normpath(posixpath.join(posixpath.dirname(path), m[1]))
        check(not name.startswith("../"), "outside release package")
        return "require('" + name + "')"

    return re.sub(r"""require\(['"](\.[^'"]*)['"]\)""", fix, src)


@lru_cache(None)
def package(name: str) -> Files:
    row = archive()[name]
    check(row["files"] == signatures(name), "package bytes differ: " + name)
    root = package_root(name) / row["folder"]
    files = {}
    for key in row["files"]:
        src = (root / key).read_text("utf8")
        if name == "commander":
            src = cjs(src).replace("Error.captureStackTrace(", "Error.captureStackTrace?.(")
        files[key] = resolve(key, src)
    if name == "commander":
        files["node-shims.js"] = (HERE / "node_shims.js").read_text("utf8")
    if name == "yaml":
        files.update({"process": "module.exports={env:{}};", "buffer": "module.exports={};"})
    return files


def bundled(key: str, files: Files) -> Files:
    pkg = project(key)
    result = package(pkg).copy()
    for path in MODULES[key]:
        name = path.split("/", 2)[-1]
        result[name] = resolve(name, files[name.rsplit("/", 1)[-1]])
    return result


def remove_imports(src: str) -> str:
    return re.sub(r"^import .*?$", "", src, flags=re.M)


def body(key: str) -> str:
    pkg = "commander" if key in archive()["commander"]["tests"] else project(key)
    header = (HERE / "assertions.js").read_text("utf8")
    src = remove_imports(test(key))
    if pkg == "yaml":
        header += "\nconst YAML=load('index.js'),{LineCounter,parseDocument}=YAML;\n"
        if key == "comments":
            header += (
                test("source")
                .replace("export function", "function")
                .replace(": TemplateStringsArray", "")
                .replace(": unknown[]", "")
            )
        if key == "number":
            src = "for(const version of ['1.1','1.2']){\n" + src + "\n}"
        src = src.replace(": unknown[][]", "").replace("!.", ".").replace(".value!\n", ".value\n")
        src = re.sub(r"(YAML\.(?:parseDocument|Document))<[A-Za-z.,<>\s]+>(?=\()", r"\1", src)
    elif pkg == "commander":
        header += """
        const commander={...load('command.js'),...load('argument.js'),...load('option.js'),...load('error.js')};
        const {Command, Argument, Option}=commander;
        """ + remove_imports(
            test("helper")
        ).replace(
            "export function", "function"
        )
    else:
        header += """
        const {parsePatch}=load('patch/parse.js'),{formatPatch,structuredPatch}=load('patch/create.js');
        const {applyPatch}=load('patch/apply.js'),{reversePatch}=load('patch/reverse.js');
        const {isWin,isUnix,unixToWin,winToUnix}=load('patch/line-endings.js');
        """
    return header + "\n" + src + "\nreturn JSON.stringify(await finish());"


def suites(name: str) -> Files:
    keys = (
        ("chain", "required", "choices", "custom-processing", "variadic")
        if name == "argument"
        else (name,)
    )
    return {k: body(k) for k in keys}


def run_all(name: str, files: Files) -> dict:
    bundle = bundled(name, files)
    jobs = suites(name)
    c = Change(name, bundle, {}, {})
    results = worker(c, [(0, v) for v in jobs.values()])
    return {k: r.get("value", r) for k, r in zip(jobs, results, strict=True)}


if __name__ == "__main__":
    from checks.responsibility.corpus import get

    for name in MODULES:
        if project(name) != "CogniX":
            print(name, run_all(name, get(name).base), flush=True)
