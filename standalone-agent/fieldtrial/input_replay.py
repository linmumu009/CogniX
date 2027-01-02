"""Post hoc diagnostics of tool argument shapes. Never change a recorded answer or score."""
from __future__ import annotations
import argparse
from collections import Counter, defaultdict

from decision_agent.model import parse_json
from discovery.record import digest, load
from integrated_agent.runtime import Runtime
from .analysis import ANALYSIS, by_id
from .arguments import Arguments
from .authority_check import CHECKS, stable
from .campaign import RECORDS
from .contract import BATCH, check
from .evaluation import SHADOW, publish
from .investigation.preflight import read, diagnostics
from .shadow import UNKNOWN, agrees, value

REPORT = BATCH / "inputs.json"
# Transcribed from the public tool signatures. Both is-number assignments have the same API.
SIG = {
    "b1": Arguments(("value",), ("options",)),
    "b2": Arguments(("args",)),
    "b3": Arguments(("value",), ("long",)),
    "b4": Arguments(("value",)),
    "b5": Arguments(("value",)),
    "b6": Arguments(("bytes",)),
}


def inspect(signature, x):
    called = []
    event = signature.read(x, called.append)
    check(called == ([x] if event["kind"] == "read" else []), "call count drift")
    return event["kind"] == "read"


def trial_point(sig, x):
    # Sensitivity analysis only. The live boundary returns an error, never this inferred argument.
    if len(sig.required) != 1 or sig.optional or type(x) in (list, dict):
        return None
    return {sig.required[0]: x}


def inputs_of(records, rows, audits):
    # Count each physically executed query once, even if all three branches later saw it.
    for group in records:
        if not group["shared"]:
            continue
        for item in [group["shared"], *group["rows"]]:
            first = item is group["shared"]
            ref = group["rows"][0]["id"] if first else item["id"]
            audit = audits[ref]
            staged = [d for d in audit["details"] if (d["phase"] == "shared") == first]
            receipts = [r for e in item["events"] if e["kind"] == "read" for r in e["receipts"]]
            for i, (d, r) in enumerate(zip(staged, receipts, strict=True)):
                x = parse_json(r["input"])
                check(
                    digest(x) == d["point"] and d["index"] == i and type(d["valid"]) is bool,
                    "unbound input or unresolved domain",
                )
                answers = [value(v) for v in r["readings"].values()]
                yield dict(
                    task=rows[ref]["task"],
                    where=item["id"],
                    i=i,
                    first=first,
                    point=d["point"],
                    domain=d["valid"],
                    x=x,
                    all_false=all(v is False for v in answers),
                    missing=any(v is UNKNOWN for v in answers),
                )


def compute():
    a, archive, trial, shadow = [load(k) for k in (ANALYSIS, RECORDS, CHECKS, SHADOW)]
    check(
        a["archive"] == digest(archive) and a["shadow"] == trial["shadow"] == digest(shadow),
        "mixed batch",
    )
    rows, archived = by_id(a["rows"]), by_id(shadow)
    public, auth, tools = [read(k) for k in ("public", "authority", "tools")]
    rt = Runtime()
    observed = list(inputs_of(archive["records"], rows, archived))
    grouped = defaultdict(list)
    for item in observed:
        grouped[item["task"]].append(item)
    totals, controls, by_task = Counter(), Counter(), {}
    alternatives = defaultdict(list)
    for task, sig in SIG.items():
        spec = auth[task]
        counter = Counter()
        for kind, points in (
            ("legitimate", spec["yes"] + diagnostics(task)),
            ("outside", spec["no"]),
        ):
            controls[kind] += len(points)
            controls[kind + "_rejected"] += sum(not inspect(sig, x) for x in points)
        failed = []
        for item in grouped[task]:
            x = item.pop("x")
            item["passed_shape"] = inspect(sig, x)
            counter.update(
                physical=1,
                opening=int(item["first"]),
                legitimate=int(item["domain"]),
                rejected=int(not item["passed_shape"]),
                false_alarm=int(item["domain"] and not item["passed_shape"]),
                missed=int(not item["domain"] and item["passed_shape"]),
            )
            if item["passed_shape"]:
                continue
            counter["rejected_all_false"] += int(item["all_false"])
            counter["rejected_missing"] += int(item["missing"])
            p = trial_point(sig, x)
            if p is not None:
                failed.append((item, p))
        # The offline domain check can rule out even a structurally plausible re-encoding.
        flags = stable(rt, {}, spec["valid"], [v for _, v in failed])
        candidates = []
        for (item, p), flag in zip(failed, flags, strict=True):
            check(type(flag) is bool, "unresolved synthetic input")
            item["reencoded_valid"] = flag
            if flag:
                candidates.append((item, p))
            else:
                counter["still_invalid"] += 1
        if candidates:
            points = [p for _, p in candidates]
            files = public[task]["files"]
            sources = {
                k: stable(rt, files, api, points)
                for k, api in {"candidate": public[task]["api"], **tools[task]}.items()
            }
            for i, (item, p) in enumerate(candidates):
                data = {k: v[i] for k, v in sources.items()}
                check(all(x is not UNKNOWN for x in data.values()), "inconclusive control")
                item.update(reencoded=digest(p), values=data)
                counter["reencoded"] += 1
                if spec["source"]:
                    changed = not agrees(data["candidate"], data[spec["source"]])
                    counter["start_mismatches"] += int(changed)
                    alternatives[item["where"]].append((p, data[spec["source"]]))
                else:
                    counter["conflicting_clients"] += int(
                        len({digest(data[k]) for k in tools[task]}) > 1
                    )
        by_task[task] = dict(counter)
        totals.update(counter)
    baseline = by_id(trial["rows"])
    results = []
    for g in archive["records"]:
        if not g["shared"]:
            continue
        for r in g["rows"]:
            uid = r["id"]
            if uid not in baseline or not rows[uid]["delivery_task"]:
                continue
            t = rows[uid]["task"]
            extra = alternatives[g["id"]] + alternatives[uid]
            measured = stable(rt, r["files"], public[t]["api"], [p for p, _ in extra])
            check(all(v is not UNKNOWN for v in measured), "unresolved file")
            mismatches = [
                digest(p) for (p, y), z in zip(extra, measured, strict=True) if not agrees(y, z)
            ]
            native = baseline[uid]["model"]["selected"]
            results.append(
                dict(
                    id=uid,
                    task=t,
                    start_blocked=native > 0,
                    points=len(extra),
                    reencoded_mismatches=mismatches,
                    version=digest(r["files"]),
                    accepted=rows[uid]["accepted"],
                )
            )
    gates = Counter()
    for r in results:
        key = "accepted" if r["accepted"] else "wrong"
        gates[key] += 1
        gates[key + "_blocked_before"] += int(r["start_blocked"])
        gates[key + "_blocked_after"] += int(r["start_blocked"] or bool(r["reencoded_mismatches"]))
    return dict(
        analysis=digest(a),
        inspection=digest(trial),
        controls=dict(controls),
        totals=dict(totals),
        tasks=by_task,
        queries=observed,
        deliveries=results,
        diagnostic_only=dict(gates),
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--create", action="store_true")
    args = parser.parse_args()
    result = compute()
    publish(REPORT, result, args.create)
    for k in ("totals", "controls", "tasks", "diagnostic_only"):
        print(k, result[k])
