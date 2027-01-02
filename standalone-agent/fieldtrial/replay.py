"""Rebuild the published trial from the project, without a desktop profile or live ledger."""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from platform import python_version

from discovery.record import digest, load
from . import analysis, authority_check, boundary, budget, recovery, evaluation, input_replay, view
from .contract import HERE, BATCH, check
from .judge import _grade, bank
from .judge.preflight import engine
from .review.__main__ import run as independent
from .shadow import audit

CROSS = BATCH / "engines.json"
CONTROLS = BATCH / "review.json"


def regrade(masked, v8=False):
    p, h = (load(HERE / "anchor" / (k + ".json")) for k in ("public", "private"))
    calibration = {t: (p[t], h[t]) for t in p}
    a = [r for r in masked if not r["task"].startswith("k")]
    k = [r for r in masked if r["task"].startswith("k")]
    with engine(v8) as (measure, stats):
        sizes = []

        def runner(files, tests):
            results = measure(files, tests)
            sizes.append(len(results))
            return results

        n = 1 if v8 else 4
        checks = {}
        for key, rows, tasks, path in (
            ("primary", a, bank(), evaluation.PRIMARY),
            ("anchors", k, calibration, evaluation.K_SCORES),
        ):
            before = sum(sizes)
            scored = _grade(rows, tasks, runner=runner, workers=n)
            evaluation.bind(rows, scored)
            evaluation.publish(path, scored, False)
            checks[key] = dict(
                rows=len(rows),
                submitted=sum(r["tested"] for r in scored),
                cases=sum(sizes) - before,
                scores=digest(scored),
            )
        before = sum(sizes)
        extra = evaluation.pressure([r for r in a if r["task"].startswith("a")], runner, workers=n)
        evaluation.publish(evaluation.EXT, extra, False)
        checks["extra"] = dict(
            rows=len(extra),
            submitted=sum(bool(r["count"]) for r in extra),
            cases=sum(sizes) - before,
            scores=digest(extra),
        )
        check(not v8 or stats["compared"] == sum(sizes), "second engine coverage")
        return dict(**stats, reports=checks, python=python_version())


def review():
    # Preserve the independent reconstruction of the negative controls, without duplicating rows.
    data = independent(HERE, detail=True)
    check(data["analysis_matches"], "independent review failed")
    return {k: data[k] for k in ("analysis_matches", "logical", "controls", "stops")}


def run(v8=False, record=False):
    masked = recovery.verify()
    _, records, rows, grades = evaluation.verified()
    check(rows == masked, "replayed terminal states changed")
    report = regrade(rows, v8)
    if v8:
        saved = report if record else load(CROSS)
        check(
            report["reports"] == saved["reports"] and report["compared"] == saved["compared"],
            "second interpreter case count changed",
        )
        if record:
            evaluation.publish(CROSS, report, True)
    print("regraded", report, flush=True)
    cards = evaluation.shadow_input(records)
    for r in cards:
        r["task"] = grades[r["id"]]["task"]
    # One independent job per case. No dependency on exported JSON residing in an ignored folder.
    with ThreadPoolExecutor(4) as pool:
        shadows = [one for (one,) in pool.map(audit, ([r] for r in cards))]
    evaluation.publish(evaluation.SHADOW, shadows, False)
    for path, fn in (
        (analysis.ANALYSIS, analysis.compute),
        (CONTROLS, review),
        (budget.AUDIT, budget.compute),
        (authority_check.CHECKS, authority_check.compute),
        (input_replay.REPORT, input_replay.compute),
        (boundary.RESULT, boundary.compute),
    ):
        computed = fn()
        evaluation.publish(path, computed, False)
        print(path.name, digest(computed), flush=True)
    html = view.PAGE.read_text("utf-8")
    check(html == view.attach(html, view.payload()), "presentation differs")
    print("offline replay OK")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--v8", action="store_true", help="also run a sandboxed offline Chromium worker"
    )
    parser.add_argument(
        "--record-v8", action="store_true", help="publish the first interpreter comparison"
    )
    args = parser.parse_args()
    if args.record_v8 and not args.v8:
        parser.error("--record-v8 requires --v8")
    run(args.v8, args.record_v8)
