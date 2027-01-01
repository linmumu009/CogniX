"""Fast reproducibility checks. No paid calls, replay sandbox or browser are needed."""
from __future__ import annotations
import argparse
from collections import Counter
import json
from checks.engineering.ledger import check, text_hash
from checks.tenth.ledger import locked, SEAL, ARCHIVE, PHYSICAL, PATCHES
from checks.tenth.sources import ROOT
from .account import HERE, publish, records, account
from .costs import report
from .coverage import candidates
from .grading import grades
from .mechanisms import analyze as switches
from .operations import timing
from .paired import analyze
from .reader import render
from .reading import report as reading
from .interruption import sensitivity
from .handoff import FILE as SETTLEMENT, report as handoff
from .second_review import RESULT as EXTRA, compare as second
from .second_order import restored
from .boundary_review import verify as boundary
from .callers import verify as direct
from .diagnose import verify as diagnosis
from .reduced import FILE as REDUCED, analyze as reduced

MANIFEST = HERE / "checksums.json"


def inventory():
    files = [SEAL, ARCHIVE, PHYSICAL, PATCHES, ROOT / "tests/test_tenth_review.py"]
    files.extend(ROOT.glob("INTEGRATED*.md"))
    files.append(ROOT / "INTEGRATED.html")
    files.extend(
        p
        for p in HERE.iterdir()
        if p != MANIFEST and p.suffix in {".md", ".js", ".html", ".py", ".json"}
    )
    return {p.relative_to(ROOT).as_posix(): text_hash(p) for p in sorted(files)}


def validate(create=False):
    locked()
    data = account()
    publish(HERE / "account.json", data)
    replay = json.loads((HERE / "replay.json").read_bytes())
    check(
        data["logical"]["calls"] == replay["questions"]
        and data["paths"] == replay["paths"]
        and data["stages"] == replay["stages"],
        "replay mismatch",
    )
    check(
        replay["tools"] == sum(len(s["actions"]) for r in records() for s in r["stages"]),
        "tool mismatch",
    )
    check(
        replay["cells"]
        == sum(test["cells"] for r in records() for s in r["stages"] for test in s["tests"]),
        "cell mismatch",
    )
    check(
        replay["writes"] == sum("exit" in x for r in records() for x in r["io"]), "writer mismatch"
    )
    comparisons = analyze()
    publish(HERE / "paired.json", comparisons)
    publish(HERE / "mechanisms.json", switches())
    publish(HERE / "costs.json", report())
    publish(HERE / "sensitivity.json", sensitivity(records()))
    publish(SETTLEMENT, handoff())
    publish(HERE / "reading.json", reading())
    followup = second()
    publish(EXTRA, followup)
    check(sum(1 for _ in restored()) == followup["paths"], "order metadata missing")
    diagnosis(boundary())
    direct()
    publish(REDUCED, reduced())
    timed = timing()
    cov = json.loads((HERE / "coverage.json").read_bytes())
    copies, sources = candidates()
    check(cov["copies"].keys() == copies.keys(), "omitted diagnostic")
    for sig, v in cov["copies"].items():
        check(
            v["sources"] == sources[sig] and grades()[sig]["ok"] == v["ok"],
            "wrong diagnostic input",
        )
    for mode in ("fixed", "contrast"):
        check(
            Counter(v[mode]["outcome"] for v in cov["copies"].values()) == cov["counts"][mode],
            "wrong diagnostic count",
        )
    render()
    publish(MANIFEST, inventory(), create)
    print(
        "verified",
        data["paths"],
        "paths",
        data["physical"]["calls"],
        "physical requests",
        len(grades()),
        "distinct copies",
        len(copies),
        "green copies",
        timed["n"],
        "timing batches",
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--create", action="store_true")
    validate(parser.parse_args().create)
