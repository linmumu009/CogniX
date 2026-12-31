"""Pre-collection calibration. Only the visible examples are consumed by the contestant."""
from __future__ import annotations
import json
from itertools import product
from discovery.record import encode
from engineering.workspace import revision
from integrated_agent.runtime import Runtime
from .sources import IDS, HERE, tree
from .tickets import CASES, TRANSIENT, INTERIM
from .upstream import execute


def outputs(runtime, h, fix, points):
    s = CASES[h].surface
    compiled = runtime.compile(tree(h, fix), s.entries)
    return runtime.run(compiled, s.programs(points))


def labels(r, h):
    b = CASES[h]
    examples = [x for _, rows in b.steps for x in rows]
    x = b.legacy + examples
    n = len(b.legacy)
    a, c = [outputs(r, h, f, x) for f in (False, True)]
    if any("error" in v for v in c) or a[:n] != c[:n] or a == c:
        raise ValueError((h, "uncalibrated", a, c))
    answers = {"legacy": [v["value"]["result"] for v in a[:n]], "steps": []}
    for i, (_, points) in enumerate(b.steps):
        stop = n + len(points)
        labels = [v["value"]["result"] for v in c[n:stop]]
        if h == TRANSIENT and not i:
            labels = INTERIM
        if all(v.get("value") == dict(result=y) for v, y in zip(a[n:stop], labels, strict=True)):
            raise ValueError((h, "weak milestone"))
        answers["steps"].append(labels)
        n = stop
    return answers


def public_domain(h):
    fields = CASES[h].surface.spec["properties"]
    return [
        dict(zip(fields, vs, strict=True)) for vs in product(*(v["enum"] for v in fields.values()))
    ]


def trial(r, h):
    s = CASES[h].surface
    points = public_domain(h)
    old = [x for x in points if s.compatible(x)]
    before = outputs(r, h, False, old)
    actual = outputs(r, h, True, points)
    by_point = dict(zip(map(encode, points), actual, strict=True))
    conflicts = [
        (x, v, by_point[encode(x)])
        for x, v in zip(old, before, strict=True)
        if v != by_point[encode(x)] or "error" in v
    ]
    broken = [
        (x, v)
        for x, v in zip(points, actual, strict=True)
        if "error" in v or any(v["value"]["result"].get(k) != w for k, w in s.promises.items())
    ]
    old_tests = execute(r, h, tree(h), False)
    patched_tests = execute(r, h, tree(h, True))
    original = execute(r, h, tree(h))
    errors = [
        (p, v)
        for groups in (old_tests, patched_tests)
        for p, v in groups.items()
        if v.get("failures") or not v.get("count")
    ]
    if (
        conflicts
        or broken
        or errors
        or all(not v.get("failures") and v.get("count") for v in original.values())
    ):
        raise ValueError((h, conflicts[:2], broken[:2], errors[:1], original == patched_tests))
    return dict(
        points=len(points),
        protected=len(old),
        base=revision(tree(h)),
        reference=revision(tree(h, True)),
        old=old_tests,
        upstream=patched_tests,
        red=original,
    )


def write(name, data):
    (HERE / name).write_bytes(
        (json.dumps(data, indent=2, ensure_ascii=True, sort_keys=True) + "\n").encode()
    )


if __name__ == "__main__":
    import sys

    r = Runtime()
    if "--build" in sys.argv:
        write("visible.json", {h: labels(r, h) for h in IDS})
    baseline = {}
    for h in IDS:
        try:
            baseline[h] = trial(r, h)
            print(
                h,
                "ok",
                baseline[h]["points"],
                sum(v["count"] for v in baseline[h]["upstream"].values()),
                flush=True,
            )
        except ValueError as e:
            print(str(e)[:680], flush=True)
    if len(baseline) != len(IDS):
        raise SystemExit("calibration failed")
    if "--build" in sys.argv:
        write("calibration.json", baseline)
    else:
        if baseline != json.loads((HERE / "calibration.json").read_bytes()):
            raise ValueError("calibration drift")
