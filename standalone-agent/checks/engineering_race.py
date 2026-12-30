"""Post-score intervention: move exactly one cleanup across the delivered-input return."""

from __future__ import annotations

import argparse
from pathlib import Path

from decision_agent.model import parse_json
from discovery.record import digest
from engineering.runner import run_tests, failures, Data
from engineering.workspace import revision
from checks.engineering.audit import records
from checks.engineering.design import SUMMARY, RECEIPTS, scopes
from checks.engineering.ledger import locked, text_hash, write_json, check
from checks.engineering_edges import FILES, Run
from checks.engineering_review.review import RESULT, outputs
from checks.engineering_review.compatibility import prepare

REPORT = RESULT.parent / "race.json"
FILE = "step-inputs.cjs"
CLEAN = "      if (this.lease.steerTransferId === queued.id) delete this.lease.steerTransferId;"
RETURN = "      if (input.delivered) return;"


def cross(src: str) -> tuple[str, str] | None:
    """Only consider a literal unbraced statement in this one catch block."""
    lines = src.splitlines(keepends=True)
    stop = [i for i, v in enumerate(lines) if v.rstrip("\r\n") == RETURN]
    a = [i for i, v in enumerate(lines) if v.strip() == "this.inputs.delete(queued.id);"]
    b = [i for i, v in enumerate(lines) if "await this.shared.queue({...scope,action:'remove'" in v]
    if not (len(stop) == len(a) == len(b) == 1 and a[0] < stop[0] < b[0]):
        return None
    matches = [i for i in range(a[0] + 1, b[0]) if lines[i].rstrip("\r\n") == CLEAN]
    if len(matches) != 1:
        return None
    before = matches[0] < stop[0]
    stmt = lines.pop(matches[0])
    idx = stop[0] - int(before)
    lines.insert(idx + int(before), stmt)
    return ("before" if before else "after", "".join(lines))


def run(run_tests_in: Run = run_tests) -> Data:
    locked()
    main = parse_json(SUMMARY.read_text("utf8"))
    check(text_hash(RECEIPTS) == main["receipts"], "mismatched results")
    tests = scopes("step")[0]

    def measure(f: FILES) -> Data:
        return {
            "version": revision(f),
            "public": failures(run_tests_in(f, tests.exposed())),
            "hidden": failures(run_tests_in(f, tests.private)),
            "legacy": failures(run_tests_in(*prepare("step", f))),
        }

    rows = []
    for entry, raw in zip(main["trials"], records(), strict=True):
        check(entry["key"] == raw["trial"]["key"], "different source")
        if entry["name"] != "step":
            continue
        row: Data = {"key": entry["key"], "submitted": entry["public"]}
        rows.append(row)
        if not entry["public"]:
            continue
        files = outputs(raw)[0]
        edit = cross(files[FILE])
        if not edit:
            row["status"] = "other_structure"
            continue
        position, code = edit
        original = measure(files)
        check(
            original["hidden"] == entry["parts"][0]["hidden_bad"] and not original["public"],
            "different initial state",
        )
        row.update(status=position, original=original, moved=measure({**files, FILE: code}))
    return {"primary": text_hash(SUMMARY), "program": text_hash(Path(__file__)), "step": rows}


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    group = p.add_mutually_exclusive_group()
    group.add_argument("--publish", action="store_true")
    group.add_argument("--v8", action="store_true")
    opt = p.parse_args()
    if opt.v8:
        from checks.engineering_v8 import browser

        with browser() as (version, worker):
            print("Chrome", version)
            data = run(worker)
    else:
        data = run()
    if opt.publish:
        write_json(REPORT, data)
    check(digest(data) == digest(parse_json(REPORT.read_text("utf8"))), "different intervention")
    for r in data["step"]:
        if "moved" in r:
            print(r["key"], r["status"], r["original"]["hidden"], "to", r["moved"]["hidden"])


if __name__ == "__main__":
    main()
