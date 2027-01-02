"""Recheck anonymous endpoints with a second engine and separately specified holdouts."""
from hashlib import sha256
import json
from discovery.record import digest, load, save
from fieldtrial.judge.preflight import engine
from .audit import _grade
from .design import BATCH, HERE, check
from .score import SCORES, LOCK, BLIND, binding


def pressure(rows, runner):
    suite = load(HERE / "holdout/checks.json")
    check(
        digest(suite) == "70d6a5a1689fc843af3585e50afb4f7b67ba1f47e002675f09f3933b337655c5",
        "holdout drift",
    )
    p, q = (load(HERE / "work" / name) for name in ("public.json", "private.json"))
    content = json.dumps(p, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode(
        "utf-8"
    )
    check(
        sha256(content).hexdigest()
        == "ffe52ee192339302aa6402bc64ccc4f318b91eb72d83cdfae3d9ec150acea6d3",
        "independent check binding",
    )

    def test(files, task):
        results = runner(files, suite[task])
        check(
            set(results) == set(suite[task])
            and set(results.values()) <= {"pass", "mismatch", "exception"},
            "unresolved pressure test",
        )
        return {k: v for k, v in results.items() if v != "pass"}

    baseline = {}
    for t in suite:
        baseline[t] = test(p[t]["files"], t)
        check(not test(q[t]["reference"], t) and baseline[t], "weak holdout")
    trials = {}
    for r in rows:
        if r["task"].startswith("a") and r["op"] == "submit":
            trials[r["id"]] = dict(
                task=r["task"], version=digest(r["files"]), fail=test(r["files"], r["task"])
            )
    return dict(extra=digest(suite), attempts=trials, start=baseline)


def cross(rows, *, compare=True):
    graded = load(SCORES)
    check(binding(rows, graded) == load(LOCK), "unsealed scores")
    with engine(compare) as (runner, stats):
        scores = _grade(rows, runner, workers=1 if compare else 4)
        check(digest(graded) == digest(scores), "grade drift")
        main = dict(stats)
        extended = pressure(rows, runner)
        total = dict(stats)
    return extended, dict(
        main=main, total=total, grades=digest(graded), additional=digest(extended)
    )


if __name__ == "__main__":
    extra, controls = cross(load(BLIND))
    save(BATCH / "extended.json", extra)
    save(BATCH / "engines.json", controls)
    print(controls)
