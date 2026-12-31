"""Stress actual write intents and time only the independent, paired validation calls."""
from __future__ import annotations
import json
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from time import perf_counter_ns
from checks.engineering.ledger import check
from checks.tenth.tickets import steps
from checks.tenth.sources import tree
from discovery.record import digest
from engineering.workspace import patch, revision
from integrated_agent.review import Review
from integrated_agent.runtime import Runtime
from integrated_agent.storage import Copy, Conflict
from .account import HERE, records, publish
from .grading import moments


def intents():
    seen = set()
    for row in records():
        if row["trial"]["arm"] != "independent":
            continue
        h = row["trial"]["h"]
        files = tree(h)
        for s in row["stages"]:
            for action in s["actions"]:
                plan = action["plan"]
                if plan.get("op") != "apply" or action["status"] == "rejected":
                    continue
                after = patch(files, plan["edits"])
                key = digest([s["authority"], revision(files), revision(after)])
                if key not in seen:
                    seen.add(key)
                    yield key, h, s["authority"], files, after
                # The full policy cannot issue a second edit with an unresolved intent.
                files = after


def recover(create=False):
    checks = []
    for key, h, scope, first, after in intents():
        modified = [n for n in first if after[n] != first[n]]
        for cut in ["before", "after"] + (["between"] if len(modified) > 1 else []):
            with TemporaryDirectory() as tmp:
                copy = Copy(Path(tmp), first)
                check(copy.begin(after, scope, cut) == "unknown", "missing interruption")
                try:
                    copy.status(scope + "-new")
                except Conflict:
                    pass
                else:
                    raise ValueError("stale scope accepted")
                state = copy.status(scope)
                want = {"before": "absent", "after": "written", "between": "partial"}[cut]
                check(state == want, "wrong diagnosis")
                missing = [n for n, s in copy.inspect().items() if s != after[n]]
                retries = []
                if missing:
                    check(copy.retry(scope) == "written", "failed recovery")
                    retries = copy.log[-2]["sent"]
                check(
                    retries == missing and copy.finish() == revision(after),
                    "excessive or incomplete retry",
                )
                checks.append(
                    dict(
                        intent=key,
                        h=h,
                        cut=cut,
                        writes=len(modified),
                        resent=len(retries),
                        status=state,
                    )
                )
        with TemporaryDirectory() as tmp:
            copy = Copy(Path(tmp), first)
            copy.begin(after, scope, "before")
            p = copy.root / modified[0]
            p.write_bytes(b"// external revision\n")
            try:
                copy.retry(scope)
            except Conflict:
                check(p.read_bytes() == b"// external revision\n", "overwrote a foreign change")
            else:
                raise ValueError("unverified overwrite")
            checks.append(
                dict(
                    intent=key,
                    h=h,
                    cut="external",
                    writes=len(modified),
                    resent=0,
                    status="refused",
                )
            )
    publish(HERE / "recovery.json", checks, create)
    return checks


def batches():
    for row in records():
        if row["trial"]["arm"] != "independent":
            continue
        for m in moments(row):
            tests = m["evidence"]["probes"]
            if tests:
                yield m, tests


def timing(create=False):
    rt = Runtime()
    rows = []
    if not create:
        rows = json.loads((HERE / "timing.json").read_bytes())
    checks = []
    for i, (m, tests) in enumerate(batches()):
        surface = steps(m["h"])[m["stage"]].surface
        args = surface.programs([e["input"] for e in tests])
        x = {
            "key": m["trial"],
            "stage": m["stage"],
            "test": m["test"],
            "version": m["version"],
            "observations": 2 * len(args),
            "jobs": digest(args),
            "first": "serial" if i % 2 else "parallel",
        }
        checks.append(x)
        if not create:
            continue
        before = tree(m["h"])
        initial = rt.compile(before, surface.entries)
        current = rt.compile(m["files"], surface.entries)
        review = Review(steps(m["h"])[m["stage"]], before, rt)
        latencies = {"parallel": [], "serial": []}
        for j in range(3):
            order = ["parallel", "serial"]
            if (i + j) % 2:
                order.reverse()
            for mode in order:
                review.parallel = mode == "parallel"
                start = perf_counter_ns()
                a, b = review.paired(initial, current, args)
                latencies[mode].append((perf_counter_ns() - start) // 1000)
                check(
                    [digest(r) for r in a] == [e["before"] for e in tests]
                    and [digest(r) for r in b] == [e["after"] for e in tests],
                    "concurrent observation drift",
                )
        rows.append({**x, "us": latencies})
    check(len(rows) == len(checks), "missing measurements")
    for row, meta in zip(rows, checks, strict=True):
        check(
            row == {**meta, "us": row["us"]}
            and set(row["us"]) == {"serial", "parallel"}
            and all(
                len(t) == 3 and all(type(y) == int and y > 0 for y in t) for t in row["us"].values()
            ),
            "timing mismatch",
        )
    if create:
        publish(HERE / "timing.json", rows, True)
    return {k: median(median(row["us"][k]) for row in rows) for k in ("serial", "parallel")} | dict(
        n=len(rows),
        faster=sum(median(row["us"]["parallel"]) < median(row["us"]["serial"]) for row in rows),
    )
