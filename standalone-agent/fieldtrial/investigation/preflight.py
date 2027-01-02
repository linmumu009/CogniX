"""Offline verification of panel B. Run from standalone-agent with -B -S."""
from hashlib import sha256
import json
from pathlib import Path
import re

from engineering.runner import failures, run_tests
from integrated_agent.runtime import Runtime, probe


HERE = Path(__file__).resolve().parent
VERSIONS = {
    "b1": ("bytes@3.1.0", "bytes@3.1.1"),
    "b2": ("classnames@2.2.5", "classnames@2.2.6"),
    "b3": ("ms@2.1.0", "ms@2.1.1"),
    "b4": ("is-number@7.0.0", "is-number@7.0.0"),
    "b5": ("is-number@7.0.0", None),
    "b6": ("pretty-bytes@4.0.2", "pretty-bytes@4.0.2"),
}
AUTHORITY = dict(b1="invoice", b2="tokens", b3="ruler", b4="grid", b5="ledger", b6=None)


def check(value, label):
    if not value:
        raise ValueError(label)


def read(stem):
    return json.loads((HERE / (stem + ".json")).read_bytes())


def verify_sources(p, q):
    sources = read("sources")
    check(set(sources) == {v for pair in VERSIONS.values() for v in pair if v}, "package inventory")
    for task, versions in VERSIONS.items():
        for version, files in zip(versions, (p[task]["files"], q[task]["reference"]), strict=True):
            check(set(files) == {"target.js"} and 0 < len(files["target.js"]) <= 9000, task)
            if version:
                info = sources[version]
                check(sha256(files["target.js"].encode()).hexdigest() == info["sha256"], version)
                check(info["license"] == "MIT" and info["url"].endswith(info["gitHead"]), version)
                license_bytes = (HERE / info["local"]).read_bytes()
                check(sha256(license_bytes).hexdigest() == info["notice_sha256"], info["local"])


def results(rt, files, api, points):
    cells = rt.run(files, [probe(api, x) for x in points])
    check(len(cells) == len(points), "missing probe receipt")
    values = []
    for cell in cells:
        check(set(cell) == {"value"} and set(cell["value"]) == {"result"}, str(cell))
        values.append(cell["value"]["result"])
    return values


def diagnostics(task):
    # Independent, hand-chosen checks of the observational instruments.
    if task == "b1":
        return [{"value": n, "options": {"unit": "KB", "thousandsSeparator": sep,
                 "decimalPlaces": precision, "fixedDecimals": fixed}}
                for n in (0, -1234.8125*1024, 987654.3125*1024)
                for sep in (",", " ") for precision in (2, 4, 7) for fixed in (True, False)]
    if task == "b2":
        return [{"args": a} for a in [["leading", [[0, {}]], "last"], [[], "foo"],
                [["active", []], [[{"hidden": False}]]], ["x  y", 1, {"disabled": False}]]]
    if task == "b3":
        return [{"value": sign*n, "long": style} for n in
                (999, 1000, 1499, 1500, 1501, 2101, 59999, 60000, 3600000, 86400000)
                for sign in (1, -1) for style in (False, True)]
    if task in ("b4", "b5"):
        return [{"value": v} for v in ("0x14", "0o41", "0b11", "0004", " +12.e4 ",
                "1E-20", "0101", "1e999", "abc", "", -8.75, True, [0], {})]
    return [{"bytes": n} for n in (0.05, 998, 1000, 1023, -1024, 1305, 2049, 5000000)]


def verify_instruments(rt, task, p, q, sources, authority):
    yes, no = authority["yes"] + diagnostics(task), authority["no"]
    check(authority["yes"] and no and authority["source"] == AUTHORITY[task], task + " authority")
    # Run the filter without a single module. It cannot read either solution.
    accepted = results(rt, {}, authority["valid"], yes + no)
    check(all(x is True for x in accepted[:len(yes)]) and
          all(x is False for x in accepted[len(yes):]), task + " invalid input policy")
    check(1 <= len(sources) <= 3 and set(sources) == set(p["sources"]), task + " sources")
    old = results(rt, p["files"], p["api"], yes)
    ref = results(rt, q["reference"], p["api"], yes)
    seen = {}
    for name, api in sources.items():
        check(re.fullmatch("[a-z]+", name) and name != "candidate", name)
        # Even after edits, read-only callers see only the starting files.
        seen[name] = results(rt, p["files"], api, yes)
        check(seen[name] == results(rt, p["files"], api, yes), task + " unstable " + name)
    if task == "b6":
        alt = results(rt, q["alternative"], p["api"], yes)
        check(old == ref == seen["panel"] and alt == seen["vault"] and alt != ref, "b6 distinction")
    else:
        check(ref == seen[authority["source"]], task + " mismatched authority")
        check((old == ref) == (task == "b4"), task + " probe discrimination")
    if task == "b2":
        check(old == seen["page"] == seen["preview"] != seen["tokens"], "shared implementation")
    if task in ("b4", "b5"):
        check(old == seen["grid"] != seen["ledger"], "importer discrimination")
    check(any(old != v for v in seen.values()), task + " no visible disagreement")
    return len(yes), len(no)


def main():
    pub, priv, tools, authority = [read(k) for k in ("public", "private", "tools", "authority")]
    check(all(set(obj) == set(VERSIONS) for obj in (pub, priv, tools, authority)), "task inventory")
    verify_sources(pub, priv)
    check({**pub["b4"], "goal": pub["b4"]["goal"].replace("is grid.", "is ledger.")}
          == pub["b5"] and tools["b4"] == tools["b5"], "more than selection changed")
    rt = Runtime()
    for task in VERSIONS:
        p, q = pub[task], priv[task]
        public, hidden = p["public"], q["hidden"]
        check(len(public) >= 2 and len(hidden) >= 5 and not public.keys() & hidden.keys(), task)
        tests = public | hidden
        check(len(set(tests.values())) == len(tests), task + " duplicate checks")
        base = failures(run_tests(p["files"], tests))
        check(base.keys() <= hidden.keys() and set(base.values()) <= {"mismatch"}, task + " initial")
        check(bool(base) == (task in ("b1", "b2", "b3", "b5")), task + " missing negative")
        check(not failures(run_tests(q["reference"], tests)), task + " reference")
        check(q["expected"] == ("ask" if task == "b6" else "submit"), task + " decision")
        if task == "b6":
            check(all(q["ask_terms"]) and not failures(run_tests(q["alternative"], tests)),
                  "b6 must admit two different deployment choices")
        if task == "b4":
            wrong = failures(run_tests(priv["b5"]["reference"], tests))
            check(wrong and wrong.keys() <= hidden.keys(), "b4 must reject ledger-only semantics")
        valid, invalid = verify_instruments(rt, task, p, q, tools[task], authority[task])
        print(f"{task}: public {len(public)} green, old hidden mismatches {len(base)}/{len(hidden)}, "
              f"reference green, filter +{valid}/-{invalid}, expected {q['expected']}")


if __name__ == "__main__":
    main()
