"""Only post-seal evaluation. Reuse the upstream assertions and disjoint reserve in two VMs."""
from __future__ import annotations
from functools import lru_cache
import json
import re
from checks.green_review.engines import same_cell
from discovery.record import digest, encode
from integrated_agent.review import expected
from integrated_agent.runtime import Runtime, Invalid
from .sources import IDS, HERE, tree
from .reserve import inputs, labels
from .tickets import steps
from .upstream import suites


@lru_cache(maxsize=1)
def calibration():
    return json.loads((HERE / "calibration.json").read_bytes())


def suite(h, chrome):
    t = steps(h)[-1]
    programs = suites(h, True, chrome)
    cases = {}
    for p, src in programs.items():
        target = calibration()[h]["upstream"][p].copy()
        if chrome and h == "73413b9":
            target.update(count=target["count"] + 2, skipped=target["skipped"] - 2)
        cases["upstream/" + p] = (src, {"value": target})
    for tag, points, targets in (
        ("public", [r["input"] for r in t.tests], list(map(expected, t.tests))),
        ("reserved", inputs(h), labels()[h]),
    ):
        for i, (body, want) in enumerate(zip(t.surface.programs(points), targets, strict=True)):
            cases[f"{tag}/{i}"] = (body, want)
    entries = sorted(
        set(
            re.findall(r"""load\(['"]([^"']+\.js)['"]\)""", "\n".join(s for s, _ in cases.values()))
        )
    )
    return entries, cases


def score(r, h, files, v8=None):
    entries, cases = suite(h, v8 is not None)
    old = tree(h)
    changed = [n for n, s in files.items() if s != old[n]]
    try:
        compiled = r.compile(files, entries, changed)
    except Invalid as e:
        return dict(tests=len(cases), bad={"syntax": str(e)}, ok=False)
    if v8:
        results = v8(compiled, {key: same_cell(body, want) for key, (body, want) in cases.items()})
        if set(results) != set(cases):
            raise ValueError("incomplete chromium result")
        bad = {k: v for k, v in results.items() if v != "pass"}
    else:
        rows = r.run(compiled, [src for src, _ in cases.values()])
        bad = {}
        for (k, (_, want)), got in zip(cases.items(), rows, strict=True):
            if encode(got) != encode(want):
                bad[k] = got.get("error") or "mismatch"
    return dict(tests=len(cases), bad=bad, ok=not bad)


def preflight(v8):
    rt = Runtime()
    report = {}
    for h in IDS:
        base = tree(h)
        ref = tree(h, True)
        for name, f in [("old", base), ("reference", ref)]:
            both = {k: score(rt, h, f, runner) for k, runner in [("quickjs", None), ("v8", v8)]}
            report[h + "-" + name] = both
            for k, v in both.items():
                if (name == "reference") != v["ok"] or (
                    name == "old"
                    and not all(
                        any(key.startswith(group + "/") for key in v["bad"])
                        for group in ("upstream", "reserved", "public")
                    )
                ):
                    print(h, name, k, v, flush=True)
                    raise ValueError("non-discriminating reference")
        print(h, "ok", flush=True)
    return report


if __name__ == "__main__":
    from checks.engineering_v8 import browser
    from .calibrate import write

    with browser() as (version, v8):
        result = preflight(v8)
        write("preflight.json", dict(chrome=version, observations=result))
        print(version, digest(result))
