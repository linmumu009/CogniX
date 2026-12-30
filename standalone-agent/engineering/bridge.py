"""A single-writer trial book. Lock each physical request before unlocking the route."""

from __future__ import annotations

import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from threading import Lock
from time import perf_counter_ns

from comparison.broker import load, save
from comparison.wire import encode
from decision_agent.model import parse_json
from discovery.record import digest
from .runner import Data, ROOT
from .work_mcp import SCHEMA, DESCRIPTION

NAME = "mcp__bench__work"
ROUTE = ["aliyun", "qwen4-max"]
HISTORY_LIMIT = 9


def connection() -> Data:
    from decision_agent.cognix import _exchange

    meta = _exchange(ROUTE, study=True)
    if (
        [meta.get("provider"), meta.get("model")] != ROUTE
        or meta["protocol"] != "openai-responses"
        or not meta.get("route")
    ):
        raise ValueError("the saved desktop deployment is unavailable")
    return meta


def safe(payload: Data) -> bool:
    return not re.search(
        r"(?i)(?:[a-z]:[\\/]+(?:users|files|applications|program files)[\\/]|sk-[a-z0-9_-]{18,}|"
        r"Bearer\s+[a-z0-9_-]{12,}|-----BEGIN .+ KEY|(?:127\.0\.0\.1|localhost):\d{3,6})",
        encode(payload),
    )


def question(prompt: str, history: list[tuple[Data, Data]], system: str) -> Data:
    inputs: list[Data] = [{"role": "user", "content": prompt}]
    for i, (plan, receipt) in enumerate(history, 1):
        index = f"call_work_{i}"
        inputs.extend(
            [
                {
                    "type": "function_call",
                    "call_id": index,
                    "name": NAME,
                    "arguments": encode({"plan": plan}),
                },
                {"type": "function_call_output", "call_id": index, "output": encode(receipt)},
            ]
        )
    return {"input": inputs, "system": system, "schema": SCHEMA, "description": DESCRIPTION}


def send(q: Data, route: str) -> Data:
    from decision_agent.cognix import _runtime

    allowed = {
        "APPDATA",
        "LOCALAPPDATA",
        "USERPROFILE",
        "SYSTEMROOT",
        "WINDIR",
        "SYSTEMDRIVE",
        "TEMP",
        "TMP",
        "TMPDIR",
        "HOME",
        "USER",
        "USERNAME",
        "LANG",
        "PATH",
    }
    env = {k: v for k, v in os.environ.items() if k.upper() in allowed}
    with TemporaryDirectory(prefix="anonymous-") as tmp:
        path = Path(tmp) / "question.json"
        path.write_text(encode({**q, "route": route}), encoding="utf8")
        env["ENGINEERING_INPUT"] = str(path)
        try:
            proc = subprocess.run(
                [str(_runtime()), str(ROOT / "desktop.cjs")],
                cwd=ROOT,
                env=env,
                timeout=120,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except (OSError, subprocess.TimeoutExpired):
            return {"error": "unresolved"}
    parts = [
        s.removeprefix(b"ENGINEERING_RESULT ")
        for s in proc.stdout.splitlines()
        if s.startswith(b"ENGINEERING_RESULT ")
    ]
    if proc.returncode or len(parts) != 1 or len(parts[0]) > 90000:
        return {"error": "bridge"}
    try:
        result = parse_json(parts[0].decode("utf8"))
        if not isinstance(result, dict) or not set(result) <= {
            "plan",
            "end",
            "error",
            "ms",
            "input_tokens",
            "output_tokens",
            "total_tokens",
        }:
            return {"error": "bridge"}
        if not safe(result):
            return {
                k: v
                for k, v in {**result, "error": "redacted"}.items()
                if k in ("error", "ms", "input_tokens", "output_tokens", "total_tokens")
            }
        return result
    except (ValueError, RecursionError, UnicodeError):
        return {"error": "format"}


class Book:
    def __init__(self, folder: Path, contract: Data, limit: int):
        self.folder = folder / "calls"
        self.folder.mkdir(exist_ok=True, parents=True)
        self.contract = digest(contract)
        self.route = contract["connection"]["route"]
        self.limit = limit
        self.cap = contract["call_cap"]
        self.stop = contract["token_stop"]
        self.lock = Lock()
        self.sent = 0
        self.tokens = 0
        self.count = 0
        self.active = 0
        for p in self.folder.glob("*.debit"):
            a = load(p.with_suffix(".reply"))
            if a["debit"] != load(p) or a["debit"]["contract"] != self.contract:
                raise ValueError("unresolved or changed call")
            self.tokens += a["reply"].get("total_tokens", 0)
            self.count += 1
        if len(list(self.folder.glob("*.reply"))) != self.count:
            raise ValueError("orphan call")

    def ask(self, run: str, stage: int, index: int, q: Data) -> Data:
        if not re.fullmatch("[a-z0-9-]+", run) or not safe(q) or not 0 <= index < HISTORY_LIMIT:
            raise ValueError("unsafe model input")
        if len(encode(q).encode()) > 360000:
            raise ValueError("excessive input")
        key = f"{run}-{stage}-{index}"
        debit = {
            "contract": self.contract,
            "run": run,
            "stage": stage,
            "turn": index,
            "request": digest(q),
            "context": digest(q["system"]),
            "chars": len(q["system"]),
            "work": digest(q["input"]),
        }
        receipt = self.folder / (key + ".reply")
        path = self.folder / (key + ".debit")
        with self.lock:
            if path.exists():
                r = load(receipt)
                # Never send again. A fresh client home or date may have changed
                # only the redacted system preamble. Keep the original debit.
                original = load(path)
                if r["debit"] != original or any(
                    original[k] != debit[k] for k in ("run", "stage", "turn", "contract", "work")
                ):
                    raise ValueError("cannot replace a paid attempt")
                return r
            if (
                receipt.exists()
                or self.count >= self.cap
                or self.sent >= self.limit
                or self.tokens >= self.stop
            ):
                raise ValueError("no call allowance")
            save(path, debit)
            self.sent += 1
            self.count += 1
            self.active += 1
        start = perf_counter_ns()
        response = send(q, self.route)
        result = {"debit": debit, "reply": response, "us": (perf_counter_ns() - start) // 1000}
        with self.lock:
            save(receipt, result)
            self.tokens += response.get("total_tokens", 0)
            self.active -= 1
        return result
