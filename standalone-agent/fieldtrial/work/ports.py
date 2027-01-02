"""Reconstruct the two single-file ports from pinned text. Never run the source here."""
from __future__ import annotations

from hashlib import sha256
from pathlib import Path
import json
import re


HERE = Path(__file__).resolve().parent
SOURCES = json.loads((HERE / "sources.json").read_bytes())


def originals(task):
    info = SOURCES[task]
    data = json.loads((HERE / "upstream" / (task + ".json")).read_bytes())
    for name, item in data.items():
        revision = info["before" if name in ("before", "prior_license") else "after"]
        if item["commit"] != revision or sha256(item["source"].encode()).hexdigest() != item["sha256"]:
            raise ValueError(f"{task}/{name}: original text or revision changed")
    for key, field in (("before", "file"), ("after", "file"), ("tests", "test"), ("license", "license")):
        if data[key]["path"] != info[field]:
            raise ValueError(f"{task}/{key}: path mismatch")
    if data["license"]["source"] != data["prior_license"]["source"]:
        raise ValueError(f"{task}: review licence change before use")
    return {k: v["source"] for k, v in data.items()}


def dates(src):
    # The public input domain is Date / epoch milliseconds. No date parsing or timezone plugin.
    code = """function requiredArgs(n, args) {
  if (args.length < n) throw new TypeError('2 arguments required')
}
function toDate(value) { return new Date(+value) }
function compareAsc(a, b) { return Math.sign(+a - +b) }
function differenceInCalendarMonths(a, b) {
  return (a.getFullYear() - b.getFullYear()) * 12 + a.getMonth() - b.getMonth()
}
"""
    if "import isLastDayOfMonth " in src:
        code += """function isLastDayOfMonth(date) {
  const end = new Date(+date)
  end.setMonth(end.getMonth() + 1, 0)
  return end.getDate() === date.getDate()
}
"""
    return code + "\nmodule.exports = " + src.split("export default ", 1)[1]


def lists(src):
    # Keep complete, unmodified method bodies for the exposed part of the interface.
    for start, end in (("pop", "toArray"), ("slice", "reverse")):
        i = src.index("Yallist.prototype." + start + " =")
        j = src.index("Yallist.prototype." + end + " =", i)
        src = src[:i] + src[j:]
    return src


def scan(src, raw):
    # Inline only the ASCII codes and the one small helper used by the scanner.
    constants = raw["lib/constants.js"]
    numbers = dict(re.findall(r"(CHAR_[A-Z_]+): (\d+),", constants))
    pattern = re.search(r"REGEX_REMOVE_BACKSLASH: (.+),", constants)[1]
    helper = raw["lib/utils.js"].split("exports.removeBackslashes = ", 1)[1].split("\n};", 1)[0]
    code = "'use strict';\nconst REGEX_REMOVE_BACKSLASH = " + pattern + ";\n"
    code += "const removeBackslashes = " + helper + "\n};\n"
    body = src[src.index("const isPathSeparator ="):]
    body = re.sub(r"/\*\*.*?\*/\s*", "", body, flags=re.S)
    body = re.sub(r"CHAR_[A-Z_]+", lambda m: numbers[m[0]], body)
    body = body.replace("utils.removeBackslashes(", "removeBackslashes(")
    # Single-space indentation keeps the escaped JSON comfortably inside the file cap.
    body = re.sub(r"^(  )+", lambda m: " " * (len(m[0]) // 2), body, flags=re.M)
    return code + "\n".join(line for line in body.splitlines() if line.strip()) + "\n"


def tag(src):
    src = src[src.index("const dedent:"):]
    src = src.replace("export default dedent;", "module.exports = dedent;")
    src = re.sub(r"^\tfunction dedent\(.*\): string;\n", "", src, flags=re.M)
    for suffix in [": DedentOptions", ": Dedent", ": TemplateStringsArray | string",
                   ": unknown[]", ": null | number", ": unknown"]:
        src = src.replace(suffix, "")
    return src.replace("precedingText: string", "precedingText")


def port(task, raw, side):
    code = raw[side]
    notice = raw["license"]
    if task == "a1":
        code = dates(code)
        # The pinned LICENSE.md links to the MIT text. Keep the contemporary
        # copyright line and supply the same MIT grant from the bundled MIT copy.
        mit = originals("a3")["license"].split("Permission is hereby granted", 1)[1]
        notice = notice.splitlines()[0] + "\nMIT License\n\nPermission is hereby granted" + mit
    elif task == "a2":
        code = lists(code)
    elif task == "a3":
        code = scan(code, raw)
    elif task == "a4":
        code = tag(code)
    elif task == "a5":
        notice = notice.split("## License", 1)[1].replace("&lt;", "<").replace("&gt;", ">")
    if "*/" in notice:
        raise ValueError("unexpected notice terminator")
    return "/*\n" + notice.strip() + "\n*/\n" + code
