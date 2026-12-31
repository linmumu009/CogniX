"""Link only the part under review. No original method may remain as a fallback."""
from __future__ import annotations
from functools import lru_cache

from checks.engineering.ledger import check
from checks.green_review.packages import package
from .source import CASES, EDIT, METHODS, snapshots

YAML = "const YAML=load('index.js'),{parseDocument}=YAML;\n"
COMMAND = """const commander={...load('command.js'),...load('help.js'),...load('option.js')};
const {Command,Help,Option}=commander;
"""
DIFF = "const {diffChars,diffArrays,applyPatch}=load('client.js');\n"
PORT = "const {incrementNodeInspectorPort:bump}=load('review.js');\n"


def prelude(k):
    if k == "address":
        return PORT
    return {"yaml": YAML, "commander": COMMAND, "diff": DIFF}[CASES[k][0]]


def swap(text, start, end, new, pos=0):
    a = text.index(start, pos)
    b = text.index(end, a + len(start))
    return text[:a] + new + text[b:]


@lru_cache(None)
def imports(k):
    p = CASES[k][0]
    if k == "address":
        return {}
    if p == "diff":
        return dict(snapshots()[k]["imports"])
    extra = package(p).copy()
    if k in METHODS:
        cls, names = METHODS[k]
        part = cls.lower() + ".js"
        s = extra[part]
        for name in names:
            # Splice before any class construction, including those inside circular imports.
            i = s.index("\n  " + name + "(")
            j = s.index("\n  }", i) + 5
            s = (
                s[:i]
                + "\n  "
                + name
                + "(...a){return require('review.js')."
                + cls
                + ".prototype."
                + name
                + ".apply(this,a);}"
                + s[j:]
            )
        extra[part] = s
    elif k == "decimal":
        extra["stringify/stringifyNumber.js"] = "module.exports=require('review.js');"
    elif k == "clock":
        path = "schema/yaml-1.1/timestamp.js"
        extra[path] = swap(
            extra[path],
            "stringify: ({ value }) => value?.toISOString()",
            "\n};",
            "stringify: require('review.js').print",
        )
    elif k in ("literal", "style", "float"):
        slots = {
            "literal": [("json/schema", "boolean", "pattern")],
            "style": [("yaml-1.1/bool", "const falseTag", "pattern")],
            "float": [
                ("core/float", "const floatNaN", "core"),
                ("yaml-1.1/float", "const floatNaN", "legacy"),
            ],
        }
        for suffix, start, name in slots[k]:
            path = "schema/" + suffix + ".js"
            s = extra[path]
            extra[path] = swap(
                s, "test: /", "\n", "test: require('review.js')." + name + ",", s.index(start)
            )
    elif k == "pair":
        path = "stringify/stringifyPair.js"
        extra[path] = swap(
            extra[path],
            "if (valueStr === '' && !ctx.inFlow)",
            "\n    }\n    else if (!explicitKey",
            "ws = require('review.js').adjust(ws,valueStr,ctx,valueComment);",
        )
    elif k == "scalar":
        path = "stringify/stringifyString.js"
        s = extra[path]
        extra[path] = swap(
            s,
            "if (/^",
            " {\n        // not allowed:",
            "if (require('review.js').needsQuote(value))",
            s.index("function plainString("),
        )
    elif k == "document":
        path = "public-api.js"
        extra[path] = swap(
            extra[path],
            "function stringify(value,",
            "\nexports.parse =",
            "const stringify = require('review.js').stringify;\n",
        )
    else:
        raise ValueError("missing caller")
    check(EDIT not in extra, "module collision")
    return extra


def link(key, module):
    check(list(module) == [EDIT], "only the module under review may change")
    return {**imports(key), **module}
