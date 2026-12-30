"""A test worker with no access to the CLI homes or model provider."""

from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import subprocess
from typing import Any

ROOT = Path(__file__).resolve().parent
NODE = shutil.which("node") or "node"
Data = dict[str, Any]


def minimal_env() -> dict[str, str]:
    return {
        k: v
        for k, v in os.environ.items()
        if k.upper() in ("SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "OS", "PROCESSOR_ARCHITECTURE")
    }


def run_tests(files: dict[str, str], cases: dict[str, str]) -> dict[str, str]:
    if not cases:
        return {}
    payload = json.dumps({"files": files, "cases": list(cases.values())}, ensure_ascii=True)
    try:
        proc = subprocess.run(
            [NODE, "--permission", "--allow-fs-read=" + str(ROOT), str(ROOT / "guest.cjs")],
            cwd=ROOT,
            env=minimal_env(),
            input=payload.encode(),
            capture_output=True,
            timeout=min(35, 5 + 2 * len(cases)),
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired:
        return dict.fromkeys(cases, "limit")
    if proc.returncode or len(proc.stdout) > 4096:
        raise RuntimeError("guest engine failed; check Node and npm ci in engineering")
    results = json.loads(proc.stdout)
    if not isinstance(results, list) or not all(
        x in ("pass", "mismatch", "exception", "unfinished", "limit") for x in results
    ):
        raise RuntimeError("invalid test receipt")
    return dict(zip(cases, results, strict=True))


def failures(result: dict[str, str]) -> dict[str, str]:
    return {k: v for k, v in result.items() if v != "pass"}
