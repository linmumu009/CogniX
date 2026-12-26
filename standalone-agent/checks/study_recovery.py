"""Hard-stop the proposal loop at durable boundaries. Only uses local test tapes."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path
from typing import Any
from unittest.mock import patch

from copy_agent import engine
from proposal_agent import experiment, ledger, sensors, study

from .study_audit import BASE, STUDIES, Data, check, check_pair, digest, read

PILOT = "pilot"
CUT = 86


def interrupt(root: Path, name: str, boundary: str) -> None:
    """Child process. Preserve real disk calls, cut after they return."""
    tape = read(STUDIES / (name + ".json"))
    spec = tape["manifest"]
    if not root.exists():
        study.start(root, spec["suite"], spec["seed"], version=spec["version"])
    original = ledger.save

    def save(where: Path, path: Path, data: Data) -> None:
        original(where, path, data)
        if path.relative_to(root).as_posix() == boundary:
            os._exit(CUT)

    def run(path: Path, **options: Any) -> Data:
        def hook(op: str, moment: str) -> None:
            if f"{path.parent.name}/{op}:{moment}" == boundary:
                os._exit(CUT)

        return engine.run(path, hook=hook, **options)

    with (
        patch.object(ledger, "save", save),
        patch.object(sensors, "save", save),
        patch.object(study, "save", save),
        patch.object(experiment, "run", run),
    ):
        result = study.execute(root, replay=tape)
        raise AssertionError((boundary, result["status"]))


def launch(*args: str, code: int) -> Data:
    result = subprocess.run(
        [sys.executable, "-B", "-E", "-S", "-X", "utf8", *args],
        cwd=BASE,
        capture_output=True,
        timeout=120,
    )
    check(result.returncode == code, str((args, result.stdout[-350:], result.stderr[-750:])))
    if code == CUT:
        return {}
    body: Data = json.loads(result.stdout)
    check(body.get("sent_now", 0) == 0, "unexpected dispatch")
    return body


def frozen(root: Path) -> dict[str, str]:
    # Include both the original and installed content. The mutable SQLite
    # journal and its locks are checked separately via check_pair.
    return {
        f.relative_to(root).as_posix(): digest(f.read_bytes())
        for pattern in ("*.json", "*.md", "*.diff")
        for f in root.rglob(pattern)
        if "scratch" not in f.parts
        and f.is_file()
        and "inbox" not in f.parts
        and ("copies" not in f.parts or "live" in f.parts or "before" in f.parts)
    }


def exercise(root: Path, name: str, cuts: list[str], pause: str = "") -> int:
    prior: dict[str, str] = {}
    for event in cuts:
        launch("-m", "checks.study_recovery", str(root), name, event, code=CUT)
        current = frozen(root)
        check(prior.items() <= current.items(), "earlier evidence changed during restart")
        prior = current
    args = ["-I", ".", "study", "replay", str(root), "--tape", str(STUDIES / (name + ".json"))]
    code = 2 if pause == "over_budget" else (3 if pause else 0)
    result = launch(*args, code=code)
    done = frozen(root)
    check(prior.items() <= done.items(), "restart rewrote a durable result")
    check(launch(*args, code=code) == result and done == frozen(root), "restart not idempotent")
    if pause == "over_budget":
        job = root / "copies/export-1-a/review"
        status = engine.run(job, steps=0)
        check(result["status"] == "conflict" and status["status"] == pause, "retried a paid draft")
        check(
            status["budget"]["spent"] == 2
            and not status["delivered"]
            and not (job / "live").exists()
            and not (root / "report.json").exists(),
            "relaxed six operation limit",
        )
    elif pause:
        check(result["reason"] == pause and not result["delivered"], "lost debit")
        check(
            not list((root / "copies").iterdir()) and not (root / "report.json").exists(),
            "published",
        )
        check(done == prior, "retried a pending action")
    else:
        check(result["status"] == "passed", "failure to resume")
        check(read(root / "tape.json") == read(STUDIES / (name + ".json")), "wrong calls")
        if name == PILOT:
            counts: Counter[str] = Counter()
            check_pair(root, result["pairs"][0], result["seed"], counts)
            check(counts["paired_success"] == 1 and counts["copies"] == 2, "missing branch")
            job = root / "copies/export-1-a/review"
            launch("-I", ".", "copy", "invalidate", str(job), "verify", "--json", code=0)
            check(launch(*args, code=2)["status"] == "conflict", "expired verification accepted")
            check(done == frozen(root), "tried to rewrite a superseded decision")
        elif name == "sensor":
            versions = result["signals"][0]["versions"]
            check(
                versions[1]["counterexample"]
                and versions[0]["predicate"] != versions[1]["predicate"],
                "no correction",
            )
        else:
            check(
                result["reading"]["status"] == "human_review"
                and not result["reading"]["delivered"],
                "certified subjective work",
            )
    return len(cuts)


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="proposal-recovery-") as tmp:
        base = Path(tmp).resolve()
        cases = [
            (PILOT, ["requests/001.json"], "unresolved_request"),
            (PILOT, ["export-1-a/draft:writing"], "over_budget"),
            (PILOT, ["evidence/export-1-a-experiment.json"], "unresolved_experiment"),
            (
                PILOT,
                [
                    "answers/001.json",
                    "evidence/export-1-prediction.json",
                    "evidence/export-1-a-reading.json",
                    "evidence/export-1-a-belief.json",
                    "evidence/export-1-a-approval.json",
                    "export-1-a/draft:ready",
                    "export-1-a/apply:effect",
                    "export-1-a/deliver:recorded",
                    "evidence/export-1-b-belief.json",
                    "export-1-b/apply:effect",
                    "report.json",
                ],
                "",
            ),
            (
                "sensor",
                [
                    "evidence/logs-3-v1-debit.json",
                    "evidence/logs-3-v2-withdrawal.json",
                    "evidence/logs-3-v2-paid-reading.json",
                ],
                "",
            ),
            ("reading", ["answers/001.json"], ""),
        ]
        total = 0
        for i, (name, cuts, pause) in enumerate(cases):
            total += exercise(base / f"case-{i}", name, cuts, pause)
            print(name, pause or "recovered", len(cuts), flush=True)
        print("hard exits", total)


if __name__ == "__main__":
    if len(sys.argv) == 4:
        interrupt(Path(sys.argv[1]), sys.argv[2], sys.argv[3])
    else:
        main()
