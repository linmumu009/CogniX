"""Optional offline second-engine check in fresh, sandboxed, offline Chromium workers."""

from __future__ import annotations

import argparse
from collections import Counter
from contextlib import contextmanager
from pathlib import Path
from typing import Callable, Iterator

from decision_agent.model import parse_json
from discovery.record import digest
from engineering.runner import ROOT, Data, run_tests
from checks.engineering.audit import records
from checks.engineering.design import FAMILY, SUMMARY, RECEIPTS, scopes
from checks.engineering.ledger import locked, check, text_hash, write_json
from checks.engineering.origins import snapshot
from checks.engineering.witness import witness
from checks.engineering_review.compatibility import prepare
from checks.engineering_review.review import RESULT, outputs

HERE = Path(__file__).resolve().parent
WORKER = HERE / "engineering_v8.js"
REPORT = RESULT.parent / "engine.json"
Run = Callable[[dict[str, str], dict[str, str]], dict[str, str]]


def bridge() -> str:
    # Keep the module resolver, test values and equality semantics identical.
    # Only the interpreter, event loop and resource guards change.
    src = (ROOT / "guest.cjs").read_text("utf8")
    shared = src[src.index("function guest(") : src.index("function one(")]
    return WORKER.read_text("utf8").replace("/* MODULE LOADER */", shared)


@contextmanager
def browser() -> Iterator[tuple[str, Run]]:
    from playwright.sync_api import sync_playwright

    script = bridge()
    with sync_playwright() as p:
        chrome = p.chromium.launch(
            channel="chrome",
            headless=True,
            chromium_sandbox=True,
            args=["--disable-background-networking", "--disable-extensions"],
        )
        try:
            ctx = chrome.new_context(offline=True, service_workers="block", permissions=[])
            ctx.route("**/*", lambda route: route.abort())
            page = ctx.new_page()
            page.set_content(
                """<meta http-equiv="Content-Security-Policy" content="default-src 'none';
            worker-src blob:; connect-src 'none'; script-src 'unsafe-eval'; base-uri 'none'">"""
            )

            # No navigation, user profile, Node bindings or host callbacks.
            def run(files: dict[str, str], tests: dict[str, str]) -> dict[str, str]:
                if not tests:
                    return {}
                outcomes = page.evaluate(script, [files, list(tests.values())])
                check(
                    isinstance(outcomes, list)
                    and all(x in ("pass", "mismatch", "exception", "limit") for x in outcomes),
                    "invalid V8 output",
                )
                return dict(zip(tests, outcomes, strict=True))

            selftest = run(
                {"x.js": "module.exports=7;"},
                {
                    "isolated": "return load('x.js')===7&&typeof process==='undefined'&&typeof document==='undefined'&&typeof require==='undefined';",
                    "reject": "return load('node:fs')===null;",
                    "async": "return (await Promise.resolve(3))===3;",
                    "negative": "return 0;",
                },
            )
            check(
                selftest
                == {
                    "isolated": "pass",
                    "reject": "exception",
                    "async": "pass",
                    "negative": "mismatch",
                },
                "worker calibration failed",
            )
            yield chrome.version, run
        finally:
            chrome.close()


def expanded(statuses: dict[str, str], bad: dict[str, str]) -> dict[str, str]:
    check(not bad.keys() - statuses.keys(), "unknown test case")
    return {k: bad.get(k, "pass") for k in statuses}


def compare(
    run: Run, files: dict[str, str], tests: dict[str, str], expected: dict[str, str]
) -> Data:
    result = run(files, tests)
    check(result.keys() == expected.keys(), "different checks")
    return {
        "n": len(tests),
        "mismatch": {k: [expected[k], v] for k, v in result.items() if expected[k] != v},
    }


def calibrate(run: Run) -> Data:
    stats: Data = {"n": 0, "mismatch": {}}
    for name in FAMILY:
        for i, task in enumerate(scopes(name)):
            tests = {**task.exposed(), **task.private}
            for k, files in (
                ("before", snapshot(name) if i == 0 else witness(name, i - 1)),
                ("reference", witness(name, i)),
            ):
                suite = compare(run, files, tests, run_tests(files, tests))
                stats["n"] += suite["n"]
                if suite["mismatch"]:
                    stats["mismatch"][f"{name}-{i}-{k}"] = suite["mismatch"]
                bundle, probes = prepare(name, files)
                legacy = compare(run, bundle, probes, run_tests(bundle, probes))
                stats["n"] += legacy["n"]
                if legacy["mismatch"]:
                    stats["mismatch"][f"{name}-{i}-{k}-legacy"] = legacy["mismatch"]
    return stats


def audit(run: Run) -> Data:
    locked()
    report = parse_json(SUMMARY.read_text("utf8"))
    secondary = parse_json(RESULT.read_text("utf8"))
    check(
        text_hash(RECEIPTS) == report["receipts"] and text_hash(SUMMARY) == secondary["summary"],
        "different inputs",
    )
    checks: Counter[str] = Counter()
    errors = {}
    for i, (row, r, add) in enumerate(
        zip(records(), report["trials"], secondary["review"], strict=True), 1
    ):
        check(row["trial"]["key"] == r["key"] == add["key"], "wrong attempt")
        for j, (files, part, old) in enumerate(
            zip(outputs(row), r["parts"], add["stages"], strict=True)
        ):
            task = scopes(r["name"])[j]
            checks["stages"] += 1
            public = expanded(task.exposed(), part["public_bad"])
            private = expanded(task.private, part["hidden_bad"])
            current = compare(run, files, {**task.exposed(), **task.private}, {**public, **private})
            checks["public"] += len(public)
            checks["hidden"] += len(private)
            if current["mismatch"]:
                errors[f"{r['key']}-{j}-main"] = current["mismatch"]
            if old["submitted"]:
                bundle, tests = prepare(r["name"], files)
                legacy = compare(run, bundle, tests, old["results"])
                checks["compatibility"] += legacy["n"]
                if legacy["mismatch"]:
                    errors[f"{r['key']}-{j}-compat"] = legacy["mismatch"]
        if i % 40 == 0:
            print(i, "attempts", len(errors), "stages with discrepancies", flush=True)
    return {
        "totals": dict(checks),
        "different": errors,
        "summary": text_hash(SUMMARY),
        "compat": text_hash(RESULT),
    }


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    mode = p.add_mutually_exclusive_group()
    mode.add_argument("--calibrate", action="store_true")
    mode.add_argument("--publish", action="store_true")
    opt = p.parse_args()
    with browser() as (version, run):
        c = calibrate(run)
        print("Chrome", version, "calibration", c, flush=True)
        if opt.calibrate:
            return
        outcomes = {"worker": text_hash(WORKER), "calibration": c, **audit(run)}
    if opt.publish:
        write_json(REPORT, {"chrome": version, **outcomes})
    saved = parse_json(REPORT.read_text("utf8"))
    print("recorded version", saved.pop("chrome"))
    check(digest(outcomes) == digest(saved), "new outcomes differ")
    print(outcomes["totals"], "discrepancies", len(outcomes["different"]))


if __name__ == "__main__":
    main()
