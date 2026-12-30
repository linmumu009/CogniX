"""Score only archived trajectories. No score or sibling is used to authorize a repair."""

from __future__ import annotations
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json

from discovery.record import digest
from engineering.runner import Data, run_tests, failures
from engineering.workspace import revision
from responsibility.agent import ARMS
from responsibility.lab import Files, Lab
from checks.engineering.ledger import check, text_hash, write_json
from .campaign import Trial, schedule, play, NEW
from .corpus import get
from .ledger import HERE, RECEIPTS, records, locked
from .variants import paired

GRADES = HERE / "grades.json"


def replay(trial: Trial, row: Data, factory=Lab) -> dict[str, Files]:
    calls = iter(row["calls"])

    def ask(*args):
        c = next(calls)
        return {k: c[k] for k in ("debit", "reply", "us")}

    rebuilt, versions = play(trial, ask, row["contract"], factory, row["times"])
    check(next(calls, None) is None and digest(row) == digest(rebuilt), "divergence " + trial.key)
    return versions


def judge(name: str, files: Files, run=run_tests) -> Data:
    t = get(name)
    results = run(files, {**t.public, **t.fixed, **t.hidden})
    return {
        "revision": revision(files),
        "pass": not failures(results),
        **{
            k: failures({s: results[s] for s in suite})
            for k, suite in (("public", t.public), ("fixed", t.fixed), ("hidden", t.hidden))
        },
    }


def counterfactual(row: Data, trial: Trial, lab: Lab) -> list[list[Data]]:
    """Measure how often the same experiment would also indict the opposite member."""
    if trial.panel == NEW:
        return []
    c = get(trial.name).change(paired(trial.name, trial.start != "fault"))
    return [lab.study(c, r["experiments"]) for r in row["arms"]["discover"]["investigations"]]


def verify_block(args: tuple[Trial, Data]) -> Data:
    trial, row = args
    versions = replay(trial, row)
    result: Data = {"key": trial.key, "receipt": digest(row)}
    if not row["arms"]:
        result["excluded"] = row["not_admitted"]
        return result
    by_version = {}
    for k in ("initial", *ARMS):
        files = versions[k]
        key = revision(files)
        if key not in by_version:
            by_version[key] = judge(trial.name, files)
        outcome = by_version[key]
        check(not outcome["public"], "lost public acceptance")
        result[k] = outcome
        if k != "initial":
            info = row["arms"][k]
            check(info["final"] == key, "foreign final version")
            check(
                (key != row["initial"]) == (info["outcome"] in ("model", "revert")),
                "unrecorded change",
            )
    if trial.panel != NEW:
        check(result["initial"]["pass"] == (trial.start == "control"), "incorrect label")
    result["opposite"] = counterfactual(row, trial, Lab())
    return result


def grade(workers: int, create: bool = False) -> Data:
    rows = records()
    with ThreadPoolExecutor(workers) as pool:
        blocks = list(pool.map(verify_block, zip(schedule(), rows, strict=True)))
    out = {"receipt_file": text_hash(RECEIPTS), "seal": digest(locked()), "blocks": blocks}
    if create:
        write_json(GRADES, out)
    check(json.loads(GRADES.read_bytes()) == out, "offline grades differ")
    print(
        "replayed",
        len(blocks),
        "blocks",
        sum(len(r["calls"]) for r in rows),
        "requests",
        digest(out),
    )
    return out


def costs(calls: list[Data]) -> Data:
    return {
        "requests": len(calls),
        "us": sum(c["us"] for c in calls),
        "unknown": sum("total_tokens" not in c["reply"] for c in calls),
        **{
            k: sum(c["reply"].get(k, 0) for c in calls)
            for k in ("input_tokens", "output_tokens", "total_tokens", "ms")
        },
    }


def tally(row: Data, g: Data, arm: str) -> Data:
    info = row["arms"][arm]
    initial = g["initial"]["pass"]
    shipped = info["outcome"] != "hold"
    valid = shipped and g[arm]["pass"]
    alarm = info["alert"]
    after = info["final"] != row["initial"]
    witness = [
        (i, j)
        for i, r in enumerate(info["investigations"])
        for j, p in enumerate(r["results"])
        if p["status"] == "witness"
    ]
    matched = any(g["opposite"][i][j]["status"] == "clear" for i, j in witness if g["opposite"])
    calls = [c for c in row["calls"] if c["arm"] == arm]
    elapsed = row["times"][arm]
    if arm == "reading":
        shared = next(c for c in row["calls"] if c["purpose"] == "design")
        calls = [shared, *calls]
        elapsed += shared["us"]
    changed_to_bad = after and bool(
        (set(g[arm]["hidden"]) - set(g["initial"]["hidden"]))
        | (set(g[arm]["fixed"]) - set(g["initial"]["fixed"]))
    )
    return {
        "n": 1,
        "bad": int(not initial),
        "good": int(initial),
        "alert": int(alarm),
        "detected": int(not initial and alarm),
        "false": int(initial and alarm),
        "released": int(shipped),
        "held": int(not shipped),
        "held_good": int(initial and not shipped),
        "changed": int(after),
        "changed_good": int(after and initial),
        "new_failure": int(changed_to_bad),
        "damaged": int(initial and shipped and not valid),
        "escape": int(shipped and not valid),
        "clean": int(valid),
        "fixed": int(valid and not initial),
        "lost": int(initial and not valid),
        "hidden_clean": int(shipped and not g[arm]["hidden"]),
        "reverted": int(info["outcome"] == "revert"),
        "model_fix": int(info["outcome"] == "model"),
        "clear_sibling": int(alarm and not initial and matched),
        "sibling_fix": int(valid and not initial and matched),
        "reproduced": len(witness),
        "elapsed_us": elapsed,
        **info["measurements"],
        **costs(calls),
    }


def table(rows: list[Data], grades: Data) -> list[Data]:
    check(
        grades["receipt_file"] == text_hash(RECEIPTS) and grades["seal"] == digest(locked()),
        "stale grades",
    )
    data = []
    for r, g in zip(rows, grades["blocks"], strict=True):
        check(g["receipt"] == digest(r), "different block")
        if r["arms"]:
            data.append(
                {
                    **r["trial"],
                    "start_revision": r["initial"],
                    "arms": {a: tally(r, g, a) for a in ARMS},
                }
            )
    return data


def totals(data: list[Data], arm: str) -> Data:
    acc = Counter()
    for t in data:
        acc.update(t["arms"][arm])
    return dict(acc)


def paired_signs(data: list[Data], other: str) -> Data:
    """Two-sided sign randomization using a whole task as the exchangeable unit."""
    changes = Counter()
    for t in data:
        changes[t["name"]] += t["arms"]["discover"]["clean"] - t["arms"][other]["clean"]
    hist = Counter({0: 1})
    for value in changes.values():
        temp = Counter()
        for difference, n in hist.items():
            temp[difference + value] += n
            temp[difference - value] += n
        hist = temp
    delta = sum(changes.values())
    return {
        "by_task": dict(changes),
        "delta": delta,
        "two_sided": sum(n for d, n in hist.items() if abs(d) >= abs(delta)) / sum(hist.values()),
    }
