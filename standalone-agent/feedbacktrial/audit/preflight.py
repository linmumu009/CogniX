"""Read-only controls. No sensitivity checks participate in these verdicts."""
from argparse import ArgumentParser
from collections import Counter

from discovery.record import digest, encode
from engineering.runner import run_tests
from fieldtrial import judge
from fieldtrial.judge.preflight import BAD, calibrate, engine
from . import IDS, bank


def preflight(runner=run_tests):
    def confirmed(files, tests):
        results = runner(files, tests)
        judge.check(set(results.values()) <= {"pass", "exception", "mismatch"}, "inconclusive control")
        return results

    calibrate(confirmed)
    tasks = bank()
    judge.check(tasks.keys() == IDS, "incomplete task inventory")
    profiles = Counter()
    report = {}
    for key, (p, q) in sorted(tasks.items()):
        pub, hid = p["public"], q["hidden"]
        bodies = [body.strip() for body in (*pub.values(), *hid.values())]
        judge.check(len(set(bodies)) == len(bodies), f"{key} repeated check")
        initial = judge.measure(p["files"], p, q, confirmed)
        good = judge.measure(q["reference"], p, q, confirmed)
        broken = judge.measure(BAD, p, q, confirmed)
        judge.check(not any(good) and all(broken), f"{key} invalid positive or negative control")
        profile = "keep" if key in {"b4", "t5", "v5"} else "repair"
        if key.endswith("6"):
            profile = "ask"
        judge.check(q["expected"] == ("ask" if profile == "ask" else "submit"), f"{key} wrong action")
        judge.check(not initial[0], f"{key} public check fails on start")
        if profile == "ask":
            if "alternative" in q:
                judge.check(q["alternative"] != q["reference"], f"{key} repeated choice")
            for files in [q[name] for name in ("reference", "alternative") if name in q]:
                judge.check(judge.valid_files(files), f"{key} invalid choice")
                row = dict(id=digest(key)[:32], task=key, op="submit", files=files, question="")
                s = judge.score(row, (p, q), initial, confirmed)
                judge.check(s["wrong"] and not (s["pass"] or s["public"] or s["hidden"]),
                            f"{key} ambiguous choice control")
        else:
            judge.check(bool(initial[1]) == (profile == "repair"), f"{key} initial state")
            # An otherwise good version is reverted to a publicly green defect, or broken outright.
            files = p["files"] if profile == "repair" else BAD
            row = dict(id=digest(key)[:32], task=key, op="submit", files=files, question="")
            s = judge.score(row, (dict(p, files=q["reference"]), q), good, confirmed)
            failed = initial if profile == "repair" else broken
            judge.check(s["wrong_edit"] and s["wrong"] and not s["pass"] and
                        s["regressions"] == dict(public=sorted(failed[0]), hidden=sorted(failed[1])),
                        f"{key} missed regression")
        profiles[profile] += 1
        report[key] = dict(profile=profile, public=len(pub), hidden=len(hid),
                           initial_hidden_failed=len(initial[1]))
    return dict(bank=digest(tasks), profiles=dict(profiles), tasks=report)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--v8", action="store_true")
    with engine(parser.parse_args().v8) as (run, stats):
        print(encode(dict(stats, **preflight(run))))
