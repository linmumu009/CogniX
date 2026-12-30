"""Prespecified contrasts. Task names, not runs or test assertions, are the clusters."""

from __future__ import annotations

from collections import Counter
from itertools import product
from statistics import median

from discovery.record import digest
from engineering.runner import Data
from engineering.stage import CLIENTS
from .cases import GROUPS
from .design import PLAIN, RECEIPTS, SEAL, SUMMARY
from .ledger import check, write_json, text_hash

ARMS = (*CLIENTS, PLAIN)
COUNTS = (
    "pass",
    "verified",
    "final",
    "public",
    "first",
    "attempted",
    "unseen_failure",
    "elapsed_us",
    "requests",
    "request_us",
    "tool_us",
    "commands",
    "recovery_requests",
    "paid_reads",
    "local",
    "blocked_rewrites",
    "changed",
    "unmetered",
    "total_tokens",
    "input_tokens",
    "output_tokens",
    "ms",
    "system_chars",
    "rule_disagreements",
    "rejected",
)


def total(rows: list[Data]) -> Data:
    n = len(rows)
    stats = {k: sum(r[k] for r in rows) for k in COUNTS}
    stats.update(
        n=n,
        stages=sum(len(r["parts"]) for r in rows),
        reasons=dict(Counter(r["reason"] for r in rows)),
        median_us=median(r["elapsed_us"] for r in rows) if n else None,
        max_us=max((r["elapsed_us"] for r in rows), default=None),
    )
    stats["prefix"] = {
        str(limit): sum(r["pass"] and all(p["requests"] <= limit for p in r["parts"]) for r in rows)
        for limit in range(1, 7)
    }
    return stats


def by_arm(rows: list[Data]) -> Data:
    return {
        arm: total([r for r in rows if r["arm"] == arm])
        for arm in ARMS
        if any(r["arm"] == arm for r in rows)
    }


def flips(deltas: list[int]) -> float:
    """Descriptive two-sided paired sign randomization at the task level."""
    values = [d for d in deltas if d]
    observed = abs(sum(values))
    return sum(
        abs(sum(d * sign for d, sign in zip(values, signs))) >= observed
        for signs in product((1, -1), repeat=len(values))
    ) / 2 ** len(values)


def compare(rows: list[Data], other: str) -> Data:
    ours = {r["block"]: r for r in rows if r["arm"] == "independent"}
    pairs = [(ours[r["block"]], r) for r in rows if r["arm"] == other]
    check(bool(pairs), "empty contrast")
    wins = [a["key"] for a, b in pairs if a["pass"] and not b["pass"]]
    losses = [a["key"] for a, b in pairs if not a["pass"] and b["pass"]]
    matched = [(a, b) for a, b in pairs if a["pass"] and b["pass"]]
    deltas: Counter[str] = Counter()
    for a, b in pairs:
        check(
            (a["name"], a["inline"], a["repeat"]) == (b["name"], b["inline"], b["repeat"]),
            "unmatched pair",
        )
        deltas[a["name"]] += int(a["pass"]) - int(b["pass"])
    joint = by_arm([r for pair in matched for r in pair])
    return {
        "n": len(pairs),
        "both": len(matched),
        "neither": len(pairs) - len(matched) - len(wins) - len(losses),
        "wins": wins,
        "losses": losses,
        "net": sum(deltas.values()),
        "by_task": dict(deltas),
        "sign_reference": flips(list(deltas.values())),
        "joint": joint,
    }


def segment(rows: list[Data]) -> Data:
    group = by_arm(rows)
    return {"arms": group, "paired": {a: compare(rows, a) for a in ARMS[1:] if a in group}}


def summarize(rows: list[Data]) -> Data:
    primary = [r for r in rows if not r["repeat"]]
    repeats = [r for r in rows if r["repeat"]]
    original = {(r["name"], r["inline"], r["arm"]): r for r in primary}
    changes: Data = {}
    for arm in CLIENTS:
        pairs = [(original[(s["name"], s["inline"], arm)], s) for s in repeats if s["arm"] == arm]
        changes[arm] = {
            "n": len(pairs),
            "gained": [b["name"] for a, b in pairs if not a["pass"] and b["pass"]],
            "lost": [b["name"] for a, b in pairs if a["pass"] and not b["pass"]],
            "same_requests": sum(a["requests"] == b["requests"] for a, b in pairs),
        }
    return {
        "seal": text_hash(SEAL),
        "receipts": text_hash(RECEIPTS),
        "overall": total(rows),
        "primary": segment(primary),
        "repeat": segment(repeats),
        "same_start": changes,
        "all": segment(rows),
        "directory": segment([r for r in primary if not r["inline"]]),
        "preloaded": segment([r for r in primary if r["inline"]]),
        "family": {k: by_arm([r for r in primary if r["family"] == k]) for k in GROUPS},
        "trials": rows,
    }


def verify(publish: bool = False, workers: int = 3) -> None:
    from decision_agent.model import parse_json
    from .audit import audit, records
    from .preflight import validate
    from .ledger import locked

    contract = locked()
    check(validate() == contract["calibration"], "changed calibration")
    rows = audit(records(), workers)
    report = summarize(rows)
    if publish:
        write_json(SUMMARY, report)
    check(digest(parse_json(SUMMARY.read_text("utf8"))) == digest(report), "different summary")
    print(
        len(rows),
        "trials",
        report["overall"]["requests"],
        "requests",
        report["overall"]["total_tokens"],
        "known tokens",
    )
    for arm, stats in report["primary"]["arms"].items():
        print(
            arm,
            stats["pass"],
            "/",
            stats["n"],
            stats["requests"],
            "requests",
            stats["total_tokens"],
            "tokens",
        )
    print("verified", digest(report))
