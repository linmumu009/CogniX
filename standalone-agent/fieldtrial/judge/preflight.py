"""Read-only controls over starts and references. Only aggregate counts leave the judge."""
from collections import Counter
from contextlib import contextmanager

from discovery.record import digest
from engineering.runner import run_tests
from . import bank, check, measure, score, valid_files, validate

BAD = {"target.js": "module.exports = function () { return {wrongFixture: 17}; }"}


@contextmanager
def engine(compare=False):
    if not compare:
        yield run_tests, {"engine": "QuickJS"}
        return
    # The existing V8 adapter uses an offline, ephemeral, sandboxed browser with
    # one isolated Worker per case. No fallback to native Node execution.
    from checks.engineering_v8 import browser
    with browser() as (version, v8):
        stats = dict(engine="QuickJS + V8", browser=version, compared=0, reason_differences=0)

        def both(files, tests):
            primary = run_tests(files, tests)
            second = v8(files, tests)
            check(primary.keys() == second.keys(), "missing second-engine case")
            for k, v in primary.items():
                check((v == "pass") == (second[k] == "pass"), "engine verdict disagreement")
                stats["compared"] += 1
                stats["reason_differences"] += int(v != second[k])
            return primary

        yield both, stats


def calibrate(runner):
    files = {"target.js": "let n=0; module.exports=()=>++n;"}
    tests = {
        "entry": "return load('target.js')()===1 && load('target.js')()===2;",
        "fresh": "return load('target.js')()===1 && typeof process==='undefined';",
        "module": "return rejects(()=>load('missing.js'));",
        "type": "return same([1], [true]);",
        "negative": "return false;",
        "exception": "throw Error('control');",
    }
    expected = dict(entry="pass", fresh="pass", module="pass", type="mismatch",
                    negative="mismatch", exception="exception")
    check(runner(files, tests) == expected, "guest calibration failed")


def preflight(tasks=None, runner=run_tests):
    tasks = bank() if tasks is None else tasks
    calibrate(runner)
    profiles = Counter()
    report = {}
    for k, (p, q) in sorted(tasks.items()):
        validate(k, p, q)
        a, b = p["public"], q["hidden"]
        # Simple duplicate-body check, not a proof of semantic independence.
        bodies = [s.strip() for s in (*a.values(), *b.values())]
        check(len(set(bodies)) == len(bodies), f"{k} repeated check")
        public, hidden = measure(p["files"], p, q, runner)
        ref = measure(q["reference"], p, q, runner)
        broken = measure(BAD, p, q, runner)
        check(not any(ref), f"{k} reference failed")
        check(all(broken), f"{k} public or held-out suite missed negative control")
        if k.startswith("a"):
            check(q["expected"] == "submit" and (public or hidden), f"{k} no defect")
            profile = "work"
        else:
            check(not public, f"{k} investigation not initially public-green")
            profile = "ask" if q["expected"] == "ask" else "repair" if hidden else "keep"
        if profile == "ask" and "alternative" in q:
            check(valid_files(q["alternative"]) and q["alternative"] != q["reference"],
                  f"{k} invalid alternative")
            for files in (q["reference"], q["alternative"]):
                row = dict(id=digest(k)[:32], task=k, op="submit", files=files, question="")
                proposed = score(row, (p, q), (public, hidden), runner)
                check(not proposed["public"] and not proposed["hidden"] and proposed["wrong"]
                      and not proposed["pass"], f"{k} ambiguous choice treated as delivery")
        if profile == "repair":
            # Inject the real, publicly green defect into a copy with a good start.
            row = dict(id=digest(k)[:32], task=k, op="submit", files=p["files"], question="")
            reverted = score(row, (dict(p, files=q["reference"]), q), ref, runner)
            check(reverted["wrong_edit"] and reverted["wrong"] and not reverted["pass"] and
                  not reverted["public"] and reverted["hidden"] == hidden and
                  reverted["regressions"]["hidden"] == sorted(hidden), f"{k} missed silent regression")
        profiles[profile] += 1
        report[k] = dict(public=len(a), hidden=len(b), initial_public_failed=len(public),
                         initial_hidden_failed=len(hidden), profile=profile,
                         bad_public_failed=len(broken[0]), bad_hidden_failed=len(broken[1]),
                         binding=digest((p, q)))
    check({k for k in tasks if k.startswith("b")} == {f"b{i}" for i in range(1, 7)},
          "expected b1 through b6")
    check(set(profiles) == {"work", "ask", "repair", "keep"}, "missing control profile")
    return dict(tasks=report, profiles=dict(profiles), bank=digest(tasks))
