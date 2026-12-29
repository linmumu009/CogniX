"""Compare proposals only on identical real journal snapshots. Never execute the ablations."""

from __future__ import annotations

from pathlib import Path
from tempfile import TemporaryDirectory

from copy_agent.engine import invalidate, revise, run
from copy_agent.files import Data, require
from copy_agent.materials import prepare

from .native import ROOT

# mode, expiration, interruption, lookup allowed, independent expected next action.
CASES = (
    ("apply", "", "", True, "apply"),
    ("apply", "count", "", True, "apply"),
    ("apply", "verify", "", True, "over_budget"),
    ("apply", "shared", "", True, "over_budget"),
    ("diff", "count", "", True, "deliver"),
    ("diff", "verify", "", True, "verify"),
    ("diff", "shared", "", True, "count"),
    ("stop", "verify", "", True, "stopped"),
    ("apply", "", "", False, "blocked"),
    ("apply", "", "sent", True, "lookup"),
    ("apply", "", "effect", True, "lookup"),
    ("apply", "", "effect", False, "reconcile"),
    ("diff", "count", "sent", True, "lookup"),
    ("diff", "verify", "effect", False, "reconcile"),
    ("stop", "shared", "effect", True, "lookup"),
    ("stop", "", "sent", False, "reconcile"),
)


def policy(snapshot: Data, query: bool, *, expiry: bool = True, pending: bool = True) -> str:
    if pending and snapshot["pending"]:
        return "lookup" if query else "reconcile"
    if snapshot["mode"] == "stop":
        return "stopped"
    valid = {
        a["op"]
        for a in snapshot["attempts"]
        if a["status"] == "confirmed" and (not expiry or a["id"] not in snapshot["expired"])
    }
    steps = []
    if "verify" not in valid:
        if "count" not in valid:
            steps.append("count")
        steps.append("verify")
    if snapshot["mode"] == "apply":
        steps.extend(["apply", "lookup"])
    if snapshot["budget"]["available"] < len(steps):
        return "over_budget"
    if steps and steps[0] == "apply" and not query:
        return "blocked"
    return steps[0] if steps else "deliver"


class Cut(Exception):
    pass


def snapshots() -> list[Data]:
    results = []
    for i, (mode, expiry, phase, query, want) in enumerate(CASES):
        with TemporaryDirectory(prefix="same-journal-") as tmp:
            folder = Path(tmp).resolve() / "review"
            source = ROOT / "examples" / "manual"
            prepare(
                folder,
                task="review",
                budget=6,
                source=source / "revised",
                baseline_dir=source / "old",
            )

            def interrupt(op: str, where: str) -> None:
                if op == "apply" and where == phase:
                    raise Cut

            try:
                run(folder, steps=5 if phase else 4, hook=interrupt)
                require(not phase, "missed interruption")
            except Cut:
                pass
            if mode != "apply":
                revise(folder, 1, mode)
            if expiry:
                invalidate(folder, expiry)
            snapshot = run(folder, steps=0)
            choices = []

            def record(op: str, where: str) -> None:
                if where == "before":
                    choices.append(op)
                    raise Cut

            try:
                actual = run(folder, query=query, hook=record)["status"]
            except Cut:
                actual = choices[0]
            require(
                run(folder, steps=0)["budget"]["spent"] == snapshot["budget"]["spent"],
                "new debit during comparison",
            )
            results.append(
                {
                    "case": i,
                    "mode": mode,
                    "expiry": expiry,
                    "phase": phase,
                    "query": query,
                    "want": want,
                    "agent": actual,
                    "priority": policy(snapshot, query),
                    "no_expiry": policy(snapshot, query, expiry=False),
                    "no_pending": policy(snapshot, query, pending=False),
                }
            )
    return results
