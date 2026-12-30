"""Additional tests after the primary campaign, with no live requests or score overrides."""

from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

from decision_agent.model import parse_json
from discovery.record import digest
from engineering.agent import Agent
from engineering.runner import Data, failures
from engineering.workspace import TOOL_LIMIT, Workspace, revision
from checks.engineering.analysis import ARMS
from checks.engineering.audit import records, basic
from checks.engineering.design import Trial, begin, schedule, scopes, RECEIPTS, SUMMARY
from checks.engineering.ledger import check, text_hash, write_json, locked
from checks.engineering.origins import snapshot
from .compatibility import probe, calibrate, OBSOLETE, FULL
from .source import HERE, SNAP

RESULT = HERE / "review.json"


def independent_lines(old: dict[str, str], plan: Data) -> dict[str, str]:
    """Apply successful line replacements in ascending order without using the original patcher."""
    result = old.copy()
    for i, (name, src) in enumerate(old.items(), 1):
        edits = sorted((e for e in plan["edits"] if e["file"] == i), key=lambda e: e["from"])
        if not edits:
            continue
        inputs = src.splitlines()
        lines = []
        start = 0
        for edit in edits:
            lo = edit["from"] - 1
            end = edit["to"]
            check(start <= lo <= end <= len(inputs), "range mismatch")
            lines.extend(inputs[start:lo])
            lines.extend(edit["text"].splitlines())
            start = end
        lines.extend(inputs[start:])
        result[name] = "\n".join(lines) + "\n"
    return result


def outputs(row: Data) -> list[dict[str, str]]:
    files = snapshot(row["trial"]["name"])
    snapshots = []
    for stage in row["stages"]:
        check(revision(files) == stage["before"], "start mismatch")
        pending = None
        for e in stage["events"]:
            check(revision(files) == e["before"], "different file before action")
            cmd = e["plan"]
            if e["status"] != "rejected":
                if cmd["op"] in ("apply", "edit"):
                    written = independent_lines(files, cmd)
                    if e["status"] == "unknown" and e["after"] == e["before"]:
                        pending = written
                    else:
                        files = written
                if cmd["op"] == "retry":
                    if pending is None:
                        raise ValueError("no missing write")
                    files, pending = pending, None
            check(revision(files) == e["after"], "different file after action")
        check(revision(files) == stage["after"], "result mismatch")
        snapshots.append(files)
    return snapshots


def analyze_calls(row: Data) -> list[Data]:
    """Substitute a local action only for an exactly matching, actually executed proposal."""
    rows = []
    for stage in row["stages"]:
        agent = Agent(row["trial"]["inline"])
        paid = {r["at"]: r for r in stage["calls"]}
        events = stage["events"]
        for n in range(len(events) + 1):
            event = events[n] if n < len(events) else None
            if n in paid:
                r = paid[n]
                response = r["reply"]
                spend = response.get("total_tokens", 0)
                plan = response.get("plan", {})
                op = plan.get("op")
                if not isinstance(op, str):
                    op = "none"
                choice = agent.next(TOOL_LIMIT - n) if n < TOOL_LIMIT else "stop"
                certain = choice in ("read", "status", "verify", "retry")
                identical = bool(certain and event and plan == event["plan"] == {"op": choice})
                if row["trial"]["arm"] == "independent":
                    check(choice == "model", "local choice disagrees")
                kind = (
                    "recovery"
                    if agent.status in ("unknown", "written", "absent")
                    else "read"
                    if op == "read"
                    else "patch"
                    if op in ("apply", "edit")
                    else "other"
                    if plan
                    else "no_action"
                )
                rows.append(
                    {
                        "stage": stage["stage"],
                        "at": n,
                        "kind": kind,
                        "op": op,
                        "local": choice,
                        "exact": identical,
                        "tokens": spend,
                        "ms": response.get("ms", 0),
                        "input": response.get("input_tokens", 0),
                        "output": response.get("output_tokens", 0),
                    }
                )
            if event:
                agent.receive(event["plan"], event["details"])
    return rows


def exam(row: Data) -> Data:
    stages = []
    trial = row["trial"]
    for i, (scope, files) in enumerate(zip(row["stages"], outputs(row), strict=True)):
        tests = probe(trial["name"], files) if scope["submitted"] else {}
        bad = failures(tests)
        stages.append(
            {
                "stage": i,
                "version": revision(files),
                "submitted": scope["submitted"],
                "results": tests,
                "new_failures": sorted(set(bad) - OBSOLETE),
                "previous_rules": sorted(set(bad) & OBSOLETE),
            }
        )
    return {
        "key": trial["key"],
        "arm": trial["arm"],
        "repeat": trial["repeat"],
        "stages": stages,
        "calls": analyze_calls(row),
    }


def first_batch(row: Data) -> Data | None:
    """First legal full write on the unchanged first scope, exactly one changed file."""
    trial = row["trial"]
    before = snapshot(trial["name"])
    for e in row["stages"][0]["events"]:
        p = e["plan"]
        if p.get("op") not in ("apply", "edit") or e["status"] == "rejected":
            continue
        if p["op"] != "apply" or e["before"] != revision(before):
            return None
        after = independent_lines(before, p)
        if sum(before[k] != s for k, s in after.items()) != 1:
            return None
        return {"name": trial["name"], "after": revision(after), "plan": p, "keys": [trial["key"]]}
    return None


def variants(rows: list[Data]) -> list[Data]:
    batches: dict[tuple[str, str], Data] = {}
    for row in rows:
        sample = first_batch(row)
        if sample:
            k = (sample["name"], sample["after"])
            if k not in batches:
                batches[k] = sample
            else:
                batches[k]["keys"].extend(sample["keys"])
    return list(batches.values())


def mirror(sample: Data) -> Data:
    """Replay each distinct replacement with three real writer dispositions."""
    name = sample["name"]
    states = {}
    for cut in ("", "before", "after"):
        with TemporaryDirectory(prefix="mirror-") as tmp:
            space = Workspace(Path(tmp), snapshot(name), cut)
            spec = Trial(0, 1, name, True, False, "independent")
            begin(space, spec, 0, scopes(name)[0])
            agent = Agent(True)
            command = sample["plan"]
            receipt = space.use(command)
            agent.receive(command, receipt)
            recovery = []
            while receipt["status"] in ("unknown", "written", "absent"):
                left = TOOL_LIMIT - len(agent.history)
                rule = basic(agent.status, agent.seen, left)
                op = agent.next(left)
                check(
                    rule == op and op in ("status", "verify", "retry"),
                    "different local reconciliation",
                )
                command = {"op": op}
                receipt = space.use(command)
                agent.receive(command, receipt)
                recovery.append(op)
            check(
                revision(space.files()) == sample["after"] and not space.pending,
                "different committed version",
            )
            check(
                sum(e["before"] != e["after"] for e in space.events) == 1, "wrong number of changes"
            )
            states[cut or "normal"] = {"receipt": receipt, "recovery": recovery}
    check(
        states["normal"]["receipt"] == states["after"]["receipt"] == states["before"]["receipt"],
        "different test results after recovery",
    )
    return {
        **{k: v for k, v in sample.items() if k != "plan"},
        "outcome": states["normal"]["receipt"],
        "before": states["before"]["recovery"],
        "after_cut": states["after"]["recovery"],
    }


def spend(calls: list[Data]) -> Data:
    return {
        "requests": len(calls),
        **{k: sum(c[k] for c in calls) for k in ("tokens", "ms", "input", "output")},
    }


def group(rows: list[Data], primary: dict[str, Data]) -> Data:
    calls = [c for r in rows for c in r["calls"]]
    bad = [r["key"] for r in rows if any(s["new_failures"] for s in r["stages"])]
    results = [s for r in rows for s in r["stages"] if s["submitted"]]

    def partition(k: str) -> Data:
        return spend([c for c in calls if c["kind"] == k])

    return {
        "n": len(rows),
        "submitted_stages": len(results),
        "tests": sum(len(s["results"]) for s in results),
        "new_failures": bad,
        "passed_with_new_failure": [k for k in bad if primary[k]["pass"]],
        "checks": dict(Counter(k for s in results for k in s["new_failures"])),
        "previous_rules": sum(len(s["previous_rules"]) for s in results),
        "exact": spend([c for c in calls if c["exact"]]),
        "retained": spend([c for c in calls if not c["exact"]]),
        "by_action": {k: partition(k) for k in ("read", "patch", "recovery", "other", "no_action")},
        "all": spend(calls),
    }


def baselines() -> Data:
    results = calibrate()
    negative = {k: sorted(failures(r)) for k, r in results.items() if failures(r)}
    check(
        negative
        == {
            "notice-base": ["event_label"],
            "rounds-1": ["cards_message"],
            "recall-1": ["old_repeats"],
            "recall-2": ["old_repeats"],
        },
        "different compatibility fixture",
    )
    return results


def review(workers: int = 3) -> Data:
    locked()
    principal = parse_json(SUMMARY.read_text("utf8"))
    check(principal["receipts"] == text_hash(RECEIPTS), "different raw receipts")
    primary = {r["key"]: r for r in principal["trials"]}
    rows = records()
    check([r["trial"] for r in rows] == [s.describe() for s in schedule()], "unexpected trials")
    base = baselines()
    with ThreadPoolExecutor(max_workers=workers) as pool:
        extra = list(pool.map(exam, rows))
        print("independent reconstruction", len(extra), flush=True)
        mirrored = list(pool.map(mirror, variants(rows)))
    all_stats = {}
    for select in ("primary", "repeat", "all"):
        subset = [r for r in extra if select == "all" or r["repeat"] == (select == "repeat")]
        all_stats[select] = {
            a: group([r for r in subset if r["arm"] == a], primary)
            for a in ARMS
            if any(r["arm"] == a for r in subset)
        }
    check(
        sum(r["all"]["requests"] for r in all_stats["all"].values())
        == principal["overall"]["requests"],
        "different request total",
    )
    check(
        sum(r["all"]["tokens"] for r in all_stats["all"].values())
        == principal["overall"]["total_tokens"],
        "different token total",
    )
    return {
        "summary": text_hash(SUMMARY),
        "tests": text_hash(SNAP),
        "full": FULL,
        "calibration": base,
        "metrics": all_stats,
        "mirrors": mirrored,
        "review": extra,
    }


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--publish", action="store_true")
    p.add_argument("--workers", type=int, choices=(1, 2, 3, 4), default=3)
    opts = p.parse_args()
    data = review(opts.workers)
    if opts.publish:
        write_json(RESULT, data)
    check(digest(parse_json(RESULT.read_text("utf8"))) == digest(data), "different review")
    print("mirrored", len(data["mirrors"]), digest(data))


if __name__ == "__main__":
    main()
