"""Exhaustive, bounded comparison and explanatory contrasts. No external model or deployment."""

from __future__ import annotations

from itertools import combinations

from discovery.record import digest, encode
from engineering.workspace import revision
from premise_agent.bench import Bench, MODULE
from premise_finite import domain, difference


def explain(spec, success, failure):
    """Find a one-field boundary, then minimize the fixed context for this boundary.

    For each assignment to the remaining fields, both the successful and failing arm
    must actually be observed. Unknown or unmeasured arms invalidate a generalization.
    """
    points = domain(spec)
    passed, failed = set(success), set(failure)
    if passed & failed or not (passed | failed) <= set(range(len(points))):
        raise ValueError("inconsistent observations")
    if not passed or not failed:
        return None
    index = {encode(x): i for i, x in enumerate(points)}
    keys = sorted(spec["properties"])
    for i in sorted(failed):
        wrong = points[i]
        for key in keys:
            for old in spec["properties"][key]["enum"]:
                j = index[encode({**wrong, key: old})]
                if j not in passed:
                    continue
                context = [k for k in keys if k != key]
                witnesses = []
                for a, point in enumerate(points):
                    if encode(point[key]) != encode(old):
                        continue
                    b = index[encode({**point, key: wrong[key]})]
                    delta = difference(wrong, point) - {key}
                    witnesses.append((delta, a in passed and b in failed))
                for size in range(len(context) + 1):
                    best = None
                    for subset in combinations(context, size):
                        pinned = set(subset)
                        matched = [valid for changed, valid in witnesses if not changed & pinned]
                        if matched and all(matched) and (not best or len(matched) > best["pairs"]):
                            best = {
                                "control": j,
                                "failure": i,
                                "parameter": key,
                                "from": old,
                                "to": wrong[key],
                                "when": {k: wrong[k] for k in subset},
                                "free": sorted(set(context) - pinned),
                                "pairs": len(matched),
                            }
                    if best:
                        return best
    return None


def labels(a, b):
    if a == "same" and b == "same":
        return "stable"
    if a == "different" and b == "different":
        return "persistent"
    if a == "different" and b == "same":
        return "fixed"
    if a == "same" and b == "different":
        return "introduced"
    return "unknown"


def compare_all(job, runner, code, previous=None, *, authorized=False, engine=None, details=False):
    if not authorized:
        raise ValueError("no permission to compare program behavior")
    points = domain(job.spec)
    bench = Bench(job, runner, engine)
    original = bench.green(code)
    if any(row["state"] != "same" for row in original):
        return {"status": "failed_existing", "records": original}

    def scan(source):
        a = bench.read(source, points, "enumerate")
        b = bench.read(source, points, "repeat")
        if not len(a) == len(b) == len(points):
            raise ValueError("incomplete scan")
        states = [
            x["state"] if encode(x) == encode(y) else "unknown" for x, y in zip(a, b, strict=True)
        ]
        return a, states, digest([a, b])

    observations, after, fingerprint = scan(code)
    buckets = {
        state: [i for i, v in enumerate(after) if v == state]
        for state in ("same", "different", "unknown")
    }
    condition = explain(job.spec, buckets["same"], buckets["different"])
    report = {
        "job": job.binding(),
        "revision": revision({MODULE: code}),
        "size": len(points),
        "order": digest(points),
        "measurements": fingerprint,
        "counts": {k: len(v) for k, v in buckets.items()},
        "condition": condition,
    }
    if previous is not None:
        prior, before, seal = scan(previous)
        status = [
            labels(u, v) if encode(a["reference"]) == encode(b["reference"]) else "unknown"
            for u, v, a, b in zip(before, after, prior, observations, strict=True)
        ]
        effects = {
            key: [i for i, v in enumerate(status) if v == key]
            for key in ("stable", "fixed", "persistent", "introduced", "unknown")
        }
        report["prior"] = {
            "revision": revision({MODULE: previous}),
            "measurements": seal,
            "counts": {k: len(v) for k, v in effects.items()},
            "condition": explain(job.spec, effects["stable"], effects["introduced"]),
        }
        if effects["introduced"]:
            i = effects["introduced"][0]
            report["prior"]["example"] = {"before": prior[i], "after": observations[i]}

    if buckets["different"]:
        i = condition["failure"] if condition else buckets["different"][0]
        control = min(
            range(len(job.calls)), key=lambda j: len(difference(job.points()[j], points[i]))
        )
        record = bench.certify(code, control, observations[i])
        report.update(status="confirmed" if record else "undetermined", proof=record)
    elif buckets["unknown"]:
        report["status"] = "undetermined"
    else:
        report["status"] = "bounded_match"
    if details:
        report["readings"] = [{**x, "state": v} for x, v in zip(observations, after, strict=True)]
    report["digest"] = digest(report)
    return report
