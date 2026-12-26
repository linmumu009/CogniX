"""Scope a run before opening any model responses. Different arms never share feedback."""

from __future__ import annotations

from pathlib import Path

from copy_agent.files import Data, directory, owner, record, require

from .bench import pair
from .experiment import exports
from .ledger import Ledger, Pause, create, save
from .pipeline import switches
from .sensors import frozen_material, sensors

SUITES: dict[str, list[int]] = {
    "pilot": [1],
    "observations": [],
    "transfer": [2, 3, 4],
    "reading": [],
}
SENSORS: dict[str, list[int]] = {
    "pilot": [],
    "observations": [3],
    "transfer": [4, 5],
    "reading": [],
}


def analogies(book: Ledger) -> Data:
    """Only test formal constraints. Human comprehension is not machine-certified."""
    lines = book.ask("explanation", "analogy", {})
    if not (len(lines) == 2 and lines[0] != lines[1] and all(20 <= len(x) <= 68 for x in lines)):
        return {"status": "rejected", "delivered": False}
    return {"status": "human_review", "delivered": False, "draft": lines}


def contract(suite: str, seed: int, version: int = 2) -> Data:
    require(type(version) is int and version in (1, 2), "未知实验协议")
    require(type(seed) is int and 0 <= seed < 2**31 and suite in SUITES, "未知实验或种子")
    kinds = SUITES[suite]
    sizes = SENSORS[suite]
    spec: Data = {
        "version": version,
        "seed": seed,
        "suite": suite,
        "limit": 6 * len(kinds) + 4 * len(sizes) + int(suite == "reading"),
        "pairs": [pair(seed, k).seal() for k in kinds],
    }
    if sizes:
        spec["logs"] = [frozen_material(seed, n) for n in sizes]
    return spec


def start(location: Path, suite: str, seed: int, *, version: int = 2) -> Data:
    manifest = contract(suite, seed, version)
    create(location, manifest)
    return {"status": "frozen", **manifest}


def execute(
    location: Path, *, live: bool = False, allowance: int = 0, replay: Data | None = None
) -> Data:
    root = directory(location)
    with owner(root):
        manifest = record(root, root / "manifest.json")
        suite, seed = manifest["suite"], manifest["seed"]
        require(manifest == contract(suite, seed, manifest["version"]), "任务或验收发生变化")
        require(not live or manifest["version"] == 2, "旧版本只能离线回放")
        book = Ledger(root, manifest, live=live, allowance=allowance, replay=replay)
        try:
            pairs = [exports(book, f"export-{kind}", pair(seed, kind)) for kind in SUITES[suite]]
            logs = [sensors(book, f"logs-{n}", n, seed) for n in SENSORS[suite]]
            human = analogies(book) if suite == "reading" else None
        except Pause as pause:
            return {
                "status": "paused",
                "reason": str(pause),
                "calls": len(book.calls),
                "sent_now": book.sends,
                "tokens": book.tokens,
                "delivered": False,
            }
        passed = all(p["status"] == "passed" for p in pairs + logs)
        if human is not None:
            passed = passed and human["status"] == "human_review"
        report = {
            "status": "passed" if passed else "incomplete",
            "scope": book.scope,
            "suite": suite,
            "seed": seed,
            "pairs": pairs,
            "calls": len(book.calls),
            "tokens": book.tokens,
            "origin": "replay" if replay is not None else "desktop",
        }
        if any("tokens" not in c["result"] for c in book.calls):
            report["usage_missing"] = sum("tokens" not in c["result"] for c in book.calls)
        if logs:
            report["signals"] = logs
            report["switches"] = switches(seed)
        if human is not None:
            report["reading"] = human
        save(root, root / "report.json", report)
        save(root, root / "tape.json", book.tape())
        return {**report, "sent_now": book.sends}
