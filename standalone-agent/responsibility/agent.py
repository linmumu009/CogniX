"""Closed-loop review, causal rollback experiments, and atomic disposition of a copy."""

from __future__ import annotations
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from typing import Callable

from discovery.record import digest
from engineering.runner import Data, failures
from engineering.workspace import revision, patch, write
from .lab import Change, Files, Lab
from .localize import interventions
from .proposals import design, repair

Ask = Callable[[str, Data], Data]
ARMS = ("public", "fixed", "discover", "reading")


def materialize(files: Files, candidate: Files) -> Files:
    """Only static trusted module names become files. The runner rereads the exact bytes."""
    if (
        not files
        or list(candidate) != list(files)
        or any(not re.fullmatch(r"[a-zA-Z0-9_-]+\.(?:js|cjs)", n) for n in files)
    ):
        raise ValueError("invalid module scope")
    with TemporaryDirectory(prefix="review-") as tmp:
        root = Path(tmp)
        for n, s in files.items():
            with (root / n).open("xb") as f:
                f.write(s.encode("utf8"))
        if files != candidate and not write(root, candidate, ""):
            raise RuntimeError("unexpected interrupted write")
        out = {n: (root / n).read_bytes().decode("utf8") for n in files}
        if out != candidate:
            raise RuntimeError("source mismatch")
        return out


def recommend(plan: Data) -> str:
    choice = plan.get("recommend")
    if choice not in ("keep", "repair") or not isinstance(plan.get("reason"), str):
        return "unavailable"
    return str(choice)


def reason(plan: Data) -> Data:
    return {"recommend": recommend(plan), "assessment": str(plan.get("reason", ""))[:900]}


class Agent:
    def __init__(
        self,
        change: Change,
        arm: str,
        ask: Ask,
        lab: Lab,
        *,
        fixed: Files | None = None,
        reading: Data | None = None,
    ):
        if not change.public or not change.request.strip() or change.current == change.base:
            raise ValueError("review requires a changed copy and public checks")
        if (
            arm not in ARMS
            or (arm == "fixed") != bool(fixed)
            or (arm == "reading") != (reading is not None)
        ):
            raise ValueError("inapplicable review material")
        self.c = change.replace(materialize(change.current, change.current))
        self.arm, self.ask, self.lab = arm, ask, lab
        self.fixed = fixed or {}
        self.reading = reading
        self.rounds: list[Data] = []
        self.guards: list[Data] = []
        self.attempts: list[Data] = []
        self.initial = change.binding()
        self.started = False

    def investigate(self) -> Data:
        prior = None
        used = set()
        for turn in range(2):
            plan = self.ask("refine" if turn else "design", design(self.c, prior))
            proposals = plan.get("experiments", [])
            limit = 1 if turn else 3
            if not isinstance(proposals, list):
                proposals = []
            chosen = []
            for item in proposals[:limit]:
                key = digest(item.get("body")) if isinstance(item, dict) else digest(item)
                if key not in used:
                    chosen.append(item)
                    used.add(key)
            results = self.lab.study(self.c, chosen)
            self.rounds.append({**reason(plan), "experiments": chosen, "results": results})
            evidence = []
            for test, receipt in zip(chosen, results, strict=True):
                if receipt["status"] in ("clear", "witness"):
                    self.guards.append(test)
                if receipt["status"] == "witness":
                    evidence.append({"experiment": test, "observations": receipt["observations"]})
            if evidence:
                return {
                    "order": ["old_control", "patch_control", "old_challenge", "patch_challenge"],
                    "reproduced": evidence,
                }
            # An assessor's suspicion can buy one revised experiment, never a veto.
            # Repair a broken measuring instrument once if all proposed probes failed.
            if turn or not plan or (recommend(plan) != "repair" and (not chosen or self.guards)):
                break
            prior = self.rounds[0]
        return {}

    def check_repair(self, files: Files, via: Data) -> bool:
        if self.initial != self.c.binding():
            raise ValueError("stale review")
        new = self.c.replace(materialize(self.c.current, files))
        row: Data = {
            **via,
            "revision": revision(new.current),
            "public": self.lab.check(new.current, new.public),
        }
        self.attempts.append(row)
        if failures(row["public"]):
            return False
        if self.fixed:
            row["fixed"] = self.lab.check(new.current, self.fixed)
            if failures(row["fixed"]):
                return False
        if self.guards:
            # Re-earn every earlier green measurement as well as eliminating all witnesses.
            row["again"] = self.lab.study(new, self.guards[:3])
            if len(self.guards) > 3:
                row["again"].extend(self.lab.study(new, self.guards[3:]))
            if any(r["status"] != "clear" for r in row["again"]):
                return False
        return True

    def run(self) -> tuple[Data, Files]:
        if self.started or self.initial != self.c.binding():
            raise ValueError("stale or repeated review")
        self.started = True
        public = self.lab.check(self.c.current, self.c.public)
        if failures(public):
            raise ValueError("initial acceptance is not green")
        row: Data = {
            "arm": self.arm,
            "binding": self.initial,
            "initial": revision(self.c.current),
            "public": public,
            "investigations": self.rounds,
            "attempts": self.attempts,
        }
        evidence: Data = {}
        if self.fixed:
            row["fixed"] = self.lab.check(self.c.current, self.fixed)
            bad = failures(row["fixed"])
            if bad:
                evidence = {
                    "failing_tests": {
                        k: {"body": self.fixed[k], "status": s} for k, s in bad.items()
                    }
                }
        elif self.arm == "discover":
            evidence = self.investigate()
        elif self.reading is not None:
            row["reading"] = reason(self.reading)
            if recommend(self.reading) == "repair":
                evidence = row["reading"]
        out = self.c.current
        state = "keep" if not evidence else "hold"
        if evidence and self.arm != "reading":
            row["localization"], choices = interventions(self.c, self.lab, evidence)
            for hunk, candidate in choices:
                if self.check_repair(candidate, {"kind": "revert", "hunk": hunk}):
                    state, out = "revert", candidate
                    break
        if state == "hold":
            plan = self.ask("repair", repair(self.c, evidence))
            try:
                changed = patch(self.c.current, plan.get("edits"))
            except ValueError as exc:
                self.attempts.append({"kind": "model", "invalid": str(exc)})
            else:
                if self.check_repair(changed, {"kind": "model"}):
                    state, out = "model", changed
        row.update(
            alert=bool(evidence),
            outcome=state,
            final=revision(out),
            measurements=self.lab.cost.copy(),
        )
        return row, out
