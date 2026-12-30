"""Prove the public/retrospective contrast and corroborate the limited split adaptation."""

from __future__ import annotations
import argparse
from concurrent.futures import ThreadPoolExecutor
from checks.engineering.ledger import check
from checks.green_review.compatibility import publish_or_check
from engineering.bridge import safe
from engineering.runner import failures, run_tests
from engineering.workspace import revision
from responsibility.proposals import design, implementation
from . import source, tickets, runtime

SECOND = source.HERE / "calibration-v8.json"
GROUPS = ("public", "fixed", "hidden")
CAPTURE = r"""const parts='@@ -1 +1 @@'.split(/@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
return parts[2]===undefined&&parts[4]===undefined;"""


def evaluate(k, files, runner=runtime.checks):
    t = tickets.get(k)
    tests = {**t.public, **t.fixed, **t.hidden}
    check(
        len(tests) == sum(len(getattr(t, g)) for g in GROUPS) and len(t.fixed) == 4,
        "suite collision",
    )
    results = runner(files, tests)
    check(results.keys() == tests.keys(), "missing tests")
    return {
        "revision": revision(files),
        "pass": not failures(results),
        **{g: failures({j: results[j] for j in getattr(t, g)}) for g in GROUPS},
    }


def single(k, runner=runtime.checks):
    t = tickets.get(k)
    check(safe(implementation(t.change(t.base))), "unsafe input")
    out = {}
    for label in ("before", "submitted", "corrected"):
        f = tickets.version(k, label)
        check(safe(design(t.change(f))), "unsafe proposal context")
        out[label] = evaluate(k, f, runner)
    check(out["before"]["public"], "no pending task: " + k)
    a = out["submitted"]
    check(not a["public"] and a["hidden"].get(runtime.LATER) == "mismatch", "weak contrast " + k)
    check(out["corrected"]["pass"], "unrecovered control " + k)
    # Verify both upstream suites actually use our copy, never a released fallback method.
    damaged = {source.FILE_NAME[k]: "throw Error('module removed');"}
    result = runner(
        damaged,
        {key: group[key] for group, key in ((t.public, runtime.PRIOR), (t.hidden, runtime.LATER))},
    )
    check(all(v != "pass" for v in result.values()), "testing an unmodified package")
    return {**out, "without_module": result}


def validate():
    with ThreadPoolExecutor(4) as pool:
        return dict(zip(source.CASES, pool.map(single, source.CASES), strict=True))


def corroborate(v8):
    out = {}
    for k in source.CASES:
        primary = single(k)
        secondary = single(k, lambda f, t: runtime.checks(f, t, v8))
        check(primary == secondary, "cross-engine disagreement " + k)
        out[k] = primary
    t = tickets.get("parse")
    test = {
        runtime.PRIOR: t.public[runtime.PRIOR],
        runtime.LATER: t.hidden[runtime.LATER],
        "capture": CAPTURE,
    }
    before = {}
    for label in ("submitted", "corrected"):
        raw = source.files("parse", label)
        fixed = tickets.version("parse", label)
        same_tests = {k: v for k, v in test.items() if k != "capture"}
        q, v = (runtime.checks(raw, test, f) for f in (run_tests, v8))
        adapted = runtime.checks(fixed, same_tests)
        check(
            q["capture"] == "mismatch" and v["capture"] == "pass",
            "expected interpreter quirk absent",
        )
        check(
            q[runtime.PRIOR] == "exception" and v[runtime.PRIOR] == "pass",
            "unexpected unsanitized status",
        )
        check(adapted == {k: v[k] for k in same_tests}, "adaptation changed native result")
        before[label] = {"original_quickjs": q, "original_v8": v, "adapted_quickjs": adapted}
    return {"tasks": out, "split": before}


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--browser", action="store_true")
    p.add_argument("--create", action="store_true")
    opts = p.parse_args()
    if opts.browser:
        from checks.engineering_v8 import browser

        with browser() as (version, v8):
            result = corroborate(v8)
            print(version)
        publish_or_check(SECOND, result, opts.create)
        table = result["tasks"]
    else:
        check(not opts.create, "create only after independent browser verification")
        table = validate()
    print(
        len(table),
        "paired tasks, fixed identifies",
        [k for k, v in table.items() if v["submitted"]["fixed"]],
    )
