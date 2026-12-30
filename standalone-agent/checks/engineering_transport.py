"""Can local steps replace whole segments without changing the inputs to later samples?

Replay recorded commands only. No fallback, API key, new sampling or hidden feedback.
Optionally launch the three pinned native executables on the same archived answers.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path

from comparison.native import binaries, CLIENTS
from decision_agent.model import parse_json
from discovery.record import digest
from engineering.runner import Data
from checks.engineering.analysis import ARMS
from checks.engineering.audit import records, no_time
from checks.engineering.design import Trial, schedule, execute, SUMMARY, RECEIPTS
from checks.engineering.ledger import binary_hash, check, locked, write_json, text_hash
from checks.engineering_review.review import RESULT

REPORT = RESULT.parent / "transport.json"


class Diverged(RuntimeError):
    """The recorded answers say nothing about the newly reached input."""


class Tape:
    def __init__(self, row: Data, native: bool = False):
        self.row = row
        self.native = native
        self.available: dict[tuple[int, str], tuple[int, Data]] = {}
        self.taken: set[tuple[int, int]] = set()
        self.context_changes = 0
        for s in row["stages"]:
            for i, c in enumerate(s["calls"]):
                key = (s["stage"], c["debit"]["work"])
                check(key not in self.available, "ambiguous input")
                self.available[key] = (i, c)

    def ask(self, run: str, stage: int, index: int, q: Data) -> Data:
        key = stage, digest(q["input"])
        if key not in self.available:
            raise Diverged(f"stage {stage+1}, no matching history")
        i, c = self.available[key]
        check((stage, i) not in self.taken, "consumed twice")
        if self.native:
            check(self.row["trial"]["key"] == run and i == index, "wrong native call")
            if digest(q["system"]) == c["debit"]["context"]:
                check(digest(q) == c["debit"]["request"], "different tool or payload")
            else:
                self.context_changes += 1
        self.taken.add((stage, i))
        # Preserve all original actions and errors, including the missing usage
        # from a service timeout. The loopback replay never sleeps or retries.
        return {"reply": c["reply"]}


def same_copy(a: Data, b: Data, native: bool = False) -> bool:
    def view(row: Data) -> list[Data]:
        keys = ["stage", "prompt", "before", "after", "submitted", "error"]
        if native:
            keys += ["client", "wire"]
        return [
            {**{k: s[k] for k in keys}, "events": [no_time(e) for e in s["events"]]}
            for s in row["stages"]
        ]

    return a["blocked_rewrites"] == b["blocked_rewrites"] and digest(view(a)) == digest(view(b))


def replay(job: tuple[Trial, Data]) -> Data:
    spec, old = job
    check(spec.describe() == old["trial"], "wrong source")
    tape = Tape(old)
    result: Data = {"key": spec.key, "matched": False}
    try:
        current = execute(replace(spec, arm="independent"), tape)
    except Diverged as exc:
        return {**result, "reason": str(exc)}
    if not same_copy(old, current):
        return {**result, "reason": "different disposition or workspace"}
    # Every omitted call must actually have caused a tool operation, and
    # both the command and its arguments must agree at the same position.
    dropped = []
    for stage, s in enumerate(old["stages"]):
        paid = {c["at"] for c in current["stages"][stage]["calls"]}
        for i, c in enumerate(s["calls"]):
            at = c["at"]
            if (stage, i) in tape.taken:
                check(at in paid, "moved sample")
                continue
            check(at not in paid and at < len(s["events"]), "uncertain skipped call")
            op = s["events"][at]["plan"]
            check(
                op == c["reply"].get("plan")
                and set(op) == {"op"}
                and op["op"] in ("read", "status", "verify", "retry"),
                "not an exact replacement",
            )
            dropped.append(
                {
                    "stage": stage,
                    "turn": i,
                    "op": op["op"],
                    "tokens": c["reply"].get("total_tokens"),
                    "us": c["us"],
                }
            )
    check(len(dropped) + len(tape.taken) == len(tape.available), "accounting mismatch")
    return {**result, "matched": True, "retained": len(tape.taken), "replaced": dropped}


def native(job: tuple[Trial, Data]) -> Data:
    spec, old = job
    tape = Tape(old, native=True)
    current = execute(spec, tape)
    matched = same_copy(old, current, native=True) and len(tape.taken) == len(tape.available)
    return {
        "key": spec.key,
        "matched": matched,
        "requests": len(tape.taken),
        "contexts_changed": tape.context_changes,
        "stages": len(current["stages"]),
    }


def totals(items: list[Data], trials: dict[str, Data]) -> Data:
    matched = [r for r in items if r["matched"]]
    skipped = [p for m in matched for p in m["replaced"]]
    return {
        "n": len(items),
        "matched": len(matched),
        "original_pass": sum(trials[m["key"]]["pass"] for m in matched),
        "reduced": sum(bool(m["replaced"]) for m in matched),
        "retained": sum(m["retained"] for m in matched),
        "replaced": len(skipped),
        "tokens": sum(p["tokens"] or 0 for p in skipped),
        "unmetered": sum(p["tokens"] is None for p in skipped),
        "us": sum(p["us"] for p in skipped),
        "read": sum(p["op"] == "read" for p in skipped),
    }


def audit(real: bool, workers: int) -> Data:
    contract = locked()
    principal = parse_json(SUMMARY.read_text("utf8"))
    check(principal["receipts"] == text_hash(RECEIPTS), "wrong raw data")
    trials = {r["key"]: r for r in principal["trials"]}
    jobs = list(zip(schedule(), records(), strict=True))
    if real:
        for c in CLIENTS:
            check(
                [binary_hash(p) for p in binaries(c)] == contract["clients"][c]["sha256"],
                "wrong build " + c,
            )
    report: Data = {"summary": text_hash(SUMMARY), "code": text_hash(Path(__file__))}
    with ThreadPoolExecutor(max_workers=workers) as pool:
        local = list(pool.map(replay, jobs))
        report["local"] = local
        for k in ("primary", "repeat", "all"):
            groups = {}
            for arm in ARMS:
                group = [
                    m
                    for m in local
                    if trials[m["key"]]["arm"] == arm
                    and (k == "all" or trials[m["key"]]["repeat"] == (k == "repeat"))
                ]
                if group:
                    groups[arm] = totals(group, trials)
            report[k] = groups
        print("local", sum(x["matched"] for x in local), "/", len(local), flush=True)
        if real:
            tasks = [j for j in jobs if j[0].arm in CLIENTS]
            results = []
            for n, record in enumerate(pool.map(native, tasks), 1):
                results.append(record)
                if n % 20 == 0 or n == len(tasks):
                    print("native", n, "/", len(tasks), flush=True)
            report["native"] = results
            print(
                "same disposition",
                sum(x["matched"] for x in results),
                "changes in system text",
                sum(x["contexts_changed"] for x in results),
            )
    return report


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--publish", action="store_true")
    p.add_argument("--native", action="store_true")
    p.add_argument("--workers", type=int, choices=range(1, 4), default=2)
    opt = p.parse_args()
    if opt.publish and not opt.native:
        p.error("--publish also requires --native")
    report = audit(opt.native, opt.workers)
    if opt.publish:
        write_json(REPORT, report)
    previous = parse_json(REPORT.read_text("utf8"))
    if not opt.native:
        previous.pop("native")
    check(digest(report) == digest(previous), "different replay")
    print("verified", digest(report))


if __name__ == "__main__":
    main()
