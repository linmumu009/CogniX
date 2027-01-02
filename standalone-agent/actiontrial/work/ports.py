"""Reconstruct the CommonJS files from the six stored upstream pairs. No JS runs here."""

from hashlib import sha256
import json
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent
SOURCES = json.loads((HERE / "sources.json").read_bytes())


def originals(task):
    info = SOURCES[task]
    data = json.loads((HERE / "upstream" / f"{task}.json").read_bytes())
    fields = {"before": "file", "after": "file", "tests": "test",
              "prior_license": "license", "license": "license"}
    if data.keys() != fields.keys():
        raise ValueError(f"{task}: incomplete upstream material")
    for name, field in fields.items():
        item = data[name]
        ref = info["before" if name in ("before", "prior_license") else "after"]
        if item["path"] != info[field] or item["commit"] != ref or not re.fullmatch("[0-9a-f]{40}", ref):
            raise ValueError(f"{task}/{name}: unexpected source identity")
        if not item["source"].strip() or sha256(item["source"].encode()).hexdigest() != item["sha256"]:
            raise ValueError(f"{task}/{name}: empty or altered file")
    if data["license"]["source"] != data["prior_license"]["source"]:
        raise ValueError(f"{task}: licence differs between revisions")
    return {k: v["source"] for k, v in data.items()}


def port(task, raw, side):
    src = raw[side]
    if task == "a1":
        src = "module.exports = flatten\n\n" + src[src.index("function flatten("):src.index("function unflatten(")]
        src = src.replace("      var isbuffer = isBuffer(value)\n", "").replace("!isbuffer && ", "")
    elif task == "a2":
        src = src.replace("var isMergeableObject = require('is-mergeable-object')",
                          "function isMergeableObject(x) {\n    return x !== null && typeof x === 'object'\n}")
    elif task == "a3":
        # Keep parseRows, its constants, and the delimiter binding in the original closure.
        constants = src[:src.index("function objectConverter")]
        binding = "  var " + next(s.strip() for s in src.splitlines() if "delimiter.charCodeAt(0);" in s)
        parser = src[src.index("  function parseRows("):src.index("  function format(")]
        src = (constants + "module.exports = function(delimiter) {\n" + binding + "\n\n"
               + parser + "  return parseRows;\n};")
    elif task == "a4":
        pass
    elif task == "a5":
        src = src.replace("typeof JSON !== 'undefined' ? JSON : require('jsonify')", "JSON")
    elif task == "a6":
        src = re.sub(r"/\*\*.*?\*/ ?", "", src, flags=re.S)
        src = re.sub(r"(?m)^[ \t]+\n", "", src)
        src = src.replace("export default class", "module.exports = class")
    else:
        raise ValueError(task)
    return "/*\n" + raw["license"].rstrip() + "\n*/\n" + src.strip() + "\n"
