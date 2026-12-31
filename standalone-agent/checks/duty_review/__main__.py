"""Replay stage eight without opening the desktop connector or paying for calls."""

from __future__ import annotations
import argparse
from collections import Counter
import subprocess
import sys

from checks.authority import evaluation, finite, ledger as second
from checks.duty import grading, ledger as first
from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from decision_agent.model import parse_json
from discovery.record import digest
from . import (
    boundary,
    bounds,
    contrast,
    controlled,
    costs,
    impact,
    legacy,
    neighbors,
    noise,
    order,
    path_shapes,
    priority,
    reality,
    renew,
    roles,
    rules,
    view,
)

HOME = first.HOME
HERE = order.HERE
RECORD = HERE / "index.json"


def load(path):
    return parse_json(path.read_text("utf8"))


def inventory():
    area = [HERE, second.HERE, first.HERE, HOME / "adjudication", HOME / "scope_agent"]
    paths = [
        p
        for folder in area
        for p in folder.iterdir()
        if p.is_file()
        and p != RECORD
        and p.suffix in (".py", ".js", ".json", ".jsonl", ".md", ".html", ".css")
    ]
    paths.extend(
        HOME / "tests" / ("test_" + name + ".py")
        for name in (
            "adjudication",
            "duty",
            "authority",
            "duty_review",
            "consumers",
            "duty_report",
            "review_extension",
            "path_shapes",
            "noise",
        )
    )
    paths.extend(
        (
            view.HTML,
            HOME / "ADJUDICATION.md",
            HOME / "ADJUDICATION-REPLAY.md",
            HOME / "review_extension.py",
        )
    )
    return {p.relative_to(HOME).as_posix(): text_hash(p) for p in sorted(paths)}


def check_engines():
    records = [load(p) for p in (grading.BROWSER, evaluation.ENGINE, reality.SECOND)]
    check(records[0]["grades"] == text_hash(grading.GRADES), "unbound primary engine report")
    check(
        records[1]["digest"] == digest(load(evaluation.GRADES)["results"]),
        "unbound transfer replay",
    )
    check(records[2]["record"] == text_hash(reality.FILE), "unbound consumer replay")
    for evidence, browser in (
        (boundary.REPLAY, boundary.BROWSER),
        (priority.FILE, priority.BROWSER),
        (contrast.FILE, contrast.BROWSER),
        (path_shapes.FILE, path_shapes.BROWSER),
    ):
        record = load(browser)
        check(record["report"] == text_hash(evidence), "unbound replay " + evidence.name)
        records.append(record)
    stats = Counter()
    for r in records:
        stats.update(
            checked=sum(r["counts"].values()),
            differences=len(r.get("disagreements", r.get("differences", []))),
        )
    return dict(stats)


def check_tables():
    publish_or_check(RECORD, inventory(), False)
    first.locked()
    second.locked()
    publish_or_check(impact.FILE, impact.evaluate(), False)
    publish_or_check(roles.FILE, roles.evaluate(), False)
    audit = load(contrast.FILE)
    check(
        audit["primary"] == text_hash(grading.GRADES)
        and audit["by_policy"] == contrast.report(audit["records"]),
        "unmatched extra inputs",
    )
    check(load(evaluation.CALIBRATION)["theory"] == finite.totals(), "changed finite examples")
    paths = load(path_shapes.FILE)
    check(
        paths["archive"] == text_hash(second.RECEIPTS)
        and paths["after_repair"] == path_shapes.counterfactual(roles.data()[0], paths["versions"]),
        "unmatched path rechecks",
    )
    doc = load(reality.FILE)
    rows = second.records()
    pairs = [(r, doc["receipts"][r["trial"]["key"]]) for r in rows]
    check(
        doc["records"] == text_hash(second.RECEIPTS)
        and doc["consumers"] == text_hash(reality.caller.FILE)
        and doc["results"] == reality.report(pairs),
        "unmatched historical consumers",
    )
    bill = costs.evaluate()
    publish_or_check(costs.FILE, bill, False)
    print("Numeric conditions", load(impact.FILE)["gate"])
    print("Recorded engine replays", check_engines())
    print("Physical charges", dict(bill["total"]))


def repeat(module, *args):
    subprocess.run(
        [sys.executable, "-X", "utf8", "-B", "-u", "-m", "checks." + module, *args],
        check=True,
        cwd=HOME,
    )


def main():
    p = argparse.ArgumentParser(description=__doc__)
    flags = p.add_mutually_exclusive_group()
    flags.add_argument("--tables-only", action="store_true", help="Counts and receipt checks only")
    flags.add_argument("--browser", action="store_true", help="Also repeat with offline Chrome")
    a = p.parse_args()
    check_tables()
    if a.tables_only:
        return
    print("Verifying subscriber, proof and release decisions", flush=True)
    first.preflight()
    grading.run()
    second.preflight()
    evaluation.run(False)
    publish_or_check(reality.CAL, reality.calibration(), False)
    reality.run()
    boundary.run()
    priority.run()
    contrast.run(False)
    path_shapes.run()
    for path, compute in (
        (rules.FILE, rules.evaluate),
        (legacy.FILE, legacy.evaluate),
        (order.ORDER, order.calibration),
        (neighbors.RESULT, neighbors.evaluate),
        (controlled.FILE, controlled.evaluate),
        (renew.FILE, renew.evaluate),
        (bounds.FILE, bounds.evaluate),
        (noise.FILE, noise.evaluate),
    ):
        publish_or_check(path, compute(), False)
    view.publish()
    if a.browser:
        repeat("duty", "browser")
        repeat("authority", "browser")
        repeat("duty_review.reality", "--browser")
        repeat("duty_review.boundary", "--browser")
        repeat("duty_review.priority", "--browser")
        repeat("duty_review.contrast", "--browser")
        repeat("duty_review.path_shapes", "--browser")
        repeat("duty_review.browser")
    print("Stage eight replay complete. No model requests.")


if __name__ == "__main__":
    main()
