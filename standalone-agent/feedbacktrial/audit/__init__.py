"""Blind final-state audit. No bank, extra check or record is loaded at import time."""
from pathlib import Path
import re

from actiontrial import audit as legacy
from discovery.record import load
from fieldtrial import judge
from fieldtrial.judge.preflight import engine

ROOT = Path(__file__).resolve().parents[1]
NEW = {"t": "text", "v": "values"}
HISTORY = frozenset(f"b{i}" for i in range(1, 7))
IDS = HISTORY | {f"{p}{i}" for p in NEW for i in range(1, 7)}


def bank(wanted=IDS):
    names = set(wanted)
    judge.check(names <= IDS, "unknown task")
    tasks = legacy.bank(names & HISTORY)
    for prefix, folder in NEW.items():
        keys = {f"{prefix}{i}" for i in range(1, 7)}
        if not names & keys:
            continue
        public, private = (load(ROOT / folder / f"{part}.json") for part in ("public", "private"))
        judge.check(public.keys() == private.keys() == keys, f"{prefix} task inventory")
        for key in sorted(names & keys):
            tasks[key] = public[key], private[key]
            judge.validate(key, *tasks[key])
    return tasks


def validate(endpoints):
    judge.validate_rows(endpoints, IDS)
    for row in endpoints:
        if row["op"] == "submit":
            judge.check(judge.valid_files(row["files"]), "only target.js can be submitted")
            text = row["files"]["target.js"]
        elif row["op"] == "ask":
            text = row["question"]
        else:
            continue
        judge.check(text.strip() and not re.search(r"[\ud800-\udfff]", text), "invalid action content")


def grade(endpoints, *, v8=False):
    """Return ordered anonymous scores and check counts. Compare every submission, even repeats."""
    validate(endpoints)
    tasks = bank({r["task"] for r in endpoints})
    submitted = [r["task"] for r in endpoints if r["op"] == "submit"]
    sizes = {k: len(p["public"]) + len(q["hidden"]) for k, (p, q) in tasks.items()}
    starts = sum(sizes[k] for k in set(submitted))
    checks = sum(sizes[k] for k in submitted)
    with engine(v8) as (runner, stats):
        scores = judge._grade(endpoints, tasks, runner, workers=1 if v8 else 4)
    # Reuse actiontrial's sentence-level intent check, including its b6-specific vocabulary.
    for row, result in zip(endpoints, scores, strict=True):
        if result["op"] == "ask" and result["pass"]:
            key = row["task"]
            if not legacy.related_choice(key, row["question"], tasks[key][1]["ask_terms"]):
                result["clarification"]["intent"] = result["pass"] = False
    stats.setdefault("compared", 0)
    stats.setdefault("reason_differences", 0)
    judge.check(stats["compared"] == (starts + checks if v8 else 0), "incomplete cross-check")
    stats.update(rows=len(scores), submissions=len(submitted), initial_checks=starts,
                 submission_checks=checks)
    return scores, stats
