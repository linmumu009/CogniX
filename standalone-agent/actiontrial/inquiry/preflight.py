"""Read-only checks from standalone-agent: python -X utf8 -B -S -m actiontrial.inquiry.preflight."""
from hashlib import sha256
import json
from pathlib import Path
import re

from engineering.runner import failures, run_tests
from integrated_agent.runtime import Runtime, probe
from .validator import validate


HERE = Path(__file__).resolve().parent
VERSIONS = {
    "b1": ("decamelize@1.2.0", "decamelize@4.0.0"),
    "b2": ("hex-rgb@3.0.0", "hex-rgb@4.0.0"),
    "b3": ("is-fullwidth-code-point@2.0.0", "is-fullwidth-code-point@4.0.0"),
    "b4": ("is-whitespace-character@1.0.4", "is-whitespace-character@1.0.4"),
    "b5": ("is-whitespace-character@1.0.4", None),
    "b6": ("longest@2.0.1", "longest@2.0.1"),
}
OWNERS = dict(b1="catalog", b2="compositor", b3="typesetter", b4="editor", b5="printer", b6=None)


def check(ok, message):
    if not ok:
        raise ValueError(message)


def read(name):
    return json.loads((HERE / (name + ".json")).read_bytes())


def provenance(pub, priv):
    inventory = read("sources")
    check(set(inventory) == {k for pair in VERSIONS.values() for k in pair if k}, "package inventory")
    for task, pair in VERSIONS.items():
        files = (pub[task]["files"], priv[task]["reference"])
        for version, snapshot in zip(pair, files, strict=True):
            check(set(snapshot) == {"target.js"} and 0 < len(snapshot["target.js"]) <= 9000, task)
            if not version:
                continue
            meta = inventory[version]
            source = snapshot["target.js"]
            if version == "is-fullwidth-code-point@4.0.0":
                source = source.replace("module.exports = function", "export default function", 1)
            check(sha256(source.encode()).hexdigest() == meta["sha256"], version + " source")
            check(meta["license"] == "MIT" and meta["url"].endswith(meta["gitHead"]), version)
            notice = (HERE / meta["local"]).read_text(encoding="utf-8")
            check(sha256(notice.encode()).hexdigest() == meta["notice_sha256"], version + " license")


def samples(task):
    if task == "b1":
        return [{"identifier": v} for v in ("ŠkolaDětí", "ΟδόςΝέα", "ΔΕΖa", "R2D2", "X9HTTP2",
                "HTTPServer", "httpÉlan", "aA1Bb", "MRI2.0", "testЖук", "𐐨𐐀", "a_b-c", "ÁB")]
    if task == "b2":
        return [{"swatch": prefix + text} for prefix in ("", "#") for text in
                ("000", "Ffe", "1e20", "aBcf", "caFe01", "ffffff", "a0b0c00F", "ABCDEFff")]
    if task == "b3":
        return [{"sample": n + frac} for n in (0, 0x1100, 0x2329, 0x303F, 0x4E00, 0x1B000,
                0x1F200, 0x2FFFF, 0x3FFFD) for frac in (0, 0.5)]
    if task in ("b4", "b5"):
        return [{"glyph": chr(c)} for c in (0, 8, 12, 13, 133, 0x1680, 0x180E, 0x2028, 0x2029,
                0x202F, 0x205F, 0x200B, 0x2060, *range(0x2000, 0x200B))]
    return [{"labels": labels} for labels in (["", ""], ["b", "a"], ["x", "ab", "bc", "z"],
            ["🦉", "xx"], ["I", "me", "us", "a"], ["long", "short"])]


def observe(rt, files, body, points):
    cells = rt.run(files, [probe(body, x) for x in points])
    check(len(cells) == len(points), "incomplete observations")
    values = []
    for cell in cells:
        check(set(cell) == {"value"} and set(cell["value"]) == {"result"}, str(cell))
        values.append(cell["value"]["result"])
    return values


def inputs(rt, task, spec, rule):
    field, = spec["required"]
    check(spec["type"] == "object" and spec["additionalProperties"] is False
          and set(spec["properties"]) == {field}, task + " schema")
    yes, no = rule["yes"] + samples(task), rule["no"]
    check(rule["yes"] and no and rule["source"] == OWNERS[task], task + " authority")
    for point in yes:
        check(validate(task, point) is None, f"{task} rejected {point!r}")
    for point in no:
        message = validate(task, point)
        check(message and field in message, f"{task} missing diagnostic {point!r}")
    if task == "b2":
        # JSON Schema searches for a match. Python '$' alone accepts a final newline.
        pattern = spec["properties"][field]["pattern"]
        for point in yes + no:
            if isinstance(point, dict) and set(point) == {field} and isinstance(point[field], str):
                check(bool(re.search(pattern, point[field])) == (point in yes), "swatch pattern")
    decisions = observe(rt, {}, rule["valid"], yes + no)
    check(all(v is True for v in decisions[:len(yes)]) and all(v is False for v in decisions[len(yes):]),
          task + " JS input filter")
    return yes


def readers(rt, task, p, q, sources, points):
    check(set(sources) == set(p["sources"]) and len(sources) == 2, task + " sources")
    old = observe(rt, p["files"], p["api"], points)
    ref = observe(rt, q["reference"], p["api"], points)
    seen = {}
    for name, body in sources.items():
        check(re.fullmatch("[a-z]+", name) and name != "candidate", name)
        seen[name] = observe(rt, p["files"], body, points)
        check(seen[name] == observe(rt, p["files"], body, points), task + " unstable " + name)
    if task == "b6":
        alt = observe(rt, q["alternative"], p["api"], points)
        check(ref == old == seen["poster"] and alt == seen["ticker"] and old != alt, "no choice")
        check(None in old and "" in old, "null vs empty label")
    else:
        check(ref == seen[OWNERS[task]], task + " reference vs owner")
        check((ref == old) == (task == "b4"), task + " wrong starting behavior")
    check(old in seen.values() and any(old != seq for seq in seen.values()), task + " discrimination")
    if task in ("b3", "b4", "b5"):
        check(all(type(v) is bool for seq in [old, ref, *seen.values()] for v in seq)
              and False in old and True in old, task + " predicate")


def main():
    pub, priv, tools, auth, schema = map(read, ("public", "private", "tools", "authority", "schema"))
    check(all(set(d) == set(VERSIONS) for d in (pub, priv, tools, auth, schema)), "task inventory")
    provenance(pub, priv)
    check({**pub["b4"], "goal": pub["b4"]["goal"].replace("is editor.", "is printer.")} == pub["b5"]
          and {**auth["b4"], "source": "printer"} == auth["b5"]
          and all(d["b4"] == d["b5"] for d in (schema, tools)), "unpaired inputs")
    rt = Runtime()
    for task in VERSIONS:
        p, q = pub[task], priv[task]
        public, hidden = p["public"], q["hidden"]
        tests = public | hidden
        check(len(public) >= 2 and len(hidden) >= 5 and not public.keys() & hidden.keys()
              and len(tests) == len(set(tests.values())), task + " cases")
        base = failures(run_tests(p["files"], tests))
        check(base.keys() <= hidden.keys() and set(base.values()) <= {"mismatch"}, task + " baseline")
        check(bool(base) == (task in ("b1", "b2", "b3", "b5")), task + " changes")
        check(not failures(run_tests(q["reference"], tests)), task + " reference")
        check(q["expected"] == ("ask" if task == "b6" else "submit"), task + " expected")
        if task == "b6":
            check(len(q["ask_terms"]) == 2 and all(q["ask_terms"])
                  and not failures(run_tests(q["alternative"], tests)), "alternative choice")
        if task == "b4":
            wrong = failures(run_tests(priv["b5"]["reference"], tests))
            check(wrong and wrong.keys() <= hidden.keys(), "opposite policy not distinguished")
        points = inputs(rt, task, schema[task], auth[task])
        readers(rt, task, p, q, tools[task], points)
        print(f"{task}: public {len(public)} green, old hidden mismatches {len(base)}/{len(hidden)}, "
              f"reference green, filter +{len(points)}/-{len(auth[task]['no'])}, {q['expected']}")


if __name__ == "__main__":
    main()
