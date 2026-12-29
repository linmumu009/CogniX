"""Bind the saved provider once. A debit without a result is never issued a second time."""

from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter_ns
from typing import Any

from copy_agent.files import Data, require, stamp
from decision_agent.cognix import _runtime
from proposal_agent.ledger import answer_ok

from .mcp import TOOL
from .native import ROOT
from .wire import encode


def elapsed(t: int) -> int:
    return (perf_counter_ns() - t) // 1000


def load(path: Path) -> Data:
    item: Data = json.loads(path.read_bytes())
    require(stamp(item["data"]) == item["checksum"], "invalid trial receipt")
    contents: Data = item["data"]
    return contents


def save(path: Path, data: Data) -> None:
    with path.open("xb") as out:
        out.write(encode({"data": data, "checksum": stamp(data)}).encode())
        out.flush()
        os.fsync(out.fileno())


def native_text(body: Data) -> str:
    """Keep only the isolated client's system text. Drop all environmental turns."""
    raw = (
        body.get("instructions")
        or body.get("system")
        or [m.get("content") for m in body.get("messages", []) if m.get("role") == "system"]
    )

    def join(obj: Any) -> str:
        if isinstance(obj, list):
            return "\n".join(join(x) for x in obj)
        if isinstance(obj, dict):
            return join(obj.get("text", ""))
        return obj if isinstance(obj, str) else ""

    system = join(raw)
    # Workspaces and homes have been replaced with an empty TemporaryDirectory.
    system = re.sub(r"(?i)\b[a-z]:[/\\][^\r\n<>\x60]+", "<directory>", system)
    system = re.sub(r"(?i)(?:/Users/|/home/|/tmp/)\S+", "<directory>", system)
    for key in ("USERPROFILE", "USERNAME", "COMPUTERNAME", "HOME"):
        value = os.environ.get(key, "")
        if len(value) > 3:
            system = re.sub(re.escape(value), "<local>", system, flags=re.IGNORECASE)
    require(
        len(system) <= 54000
        and not re.search(
            r"(?i)127\.0\.0\.1:\d{3,6}|sk-[a-z0-9_-]{18,}|Bearer\s+[a-z0-9_-]{12,}|-----BEGIN .+ KEY|\b[A-Z]:\\",
            system,
        ),
        "unsafe or excessive system context",
    )
    return system


def contains(body: Data, expected: str) -> bool:
    def walk(x: Any) -> bool:
        if isinstance(x, str):
            return expected in x or encode(expected)[1:-1] in x
        if isinstance(x, list):
            return any(walk(o) for o in x)
        if isinstance(x, dict):
            return any(walk(o) for o in x.values())
        return False

    return walk(body.get("input", body.get("messages", [])))


def question(prompt: str, history: list[tuple[str, Data]], system: str, allow: bool) -> Data:
    inputs: list[Data] = [{"role": "user", "content": prompt}]
    for i, (plan, output) in enumerate(history):
        call_id = "call_" + str(i)
        inputs.extend(
            [
                {
                    "type": "function_call",
                    "name": "mcp__bench__probe",
                    "call_id": call_id,
                    "arguments": encode({"plan": plan}),
                },
                {"type": "function_call_output", "call_id": call_id, "output": encode(output)},
            ]
        )
    return {
        "input": inputs,
        "system": system,
        "name": "mcp__bench__probe" if allow else "",
        "tool": TOOL,
    }


def send(q: Data, route: str) -> Data:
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
    with TemporaryDirectory(prefix="proposal-") as folder:
        p = Path(folder) / "question.json"
        p.write_text(encode({**q, "route": route}), encoding="utf-8")
        env["FIELD_INPUT"] = str(p)
        script = ROOT / "cognix/field.cjs"
        try:
            proc = subprocess.run(
                [str(_runtime()), str(script)],
                cwd=script.parent,
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=100,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except (OSError, subprocess.TimeoutExpired):
            return {"error": "unresolved"}
    lines = [
        s.removeprefix(b"FIELD_RESULT ")
        for s in proc.stdout.splitlines()
        if s.startswith(b"FIELD_RESULT ")
    ]
    if proc.returncode or len(lines) != 1 or len(lines[0]) > 8192:
        return {"error": "bridge"}
    reply: Data = json.loads(lines[0])
    require(
        set(reply)
        <= {"kind", "value", "error", "ms", "input_tokens", "output_tokens", "total_tokens"},
        "unexpected fields",
    )
    require(
        "error" in reply
        or (reply["kind"] in ("probe", "final") and answer_ok("numeric", reply["value"])),
        "unexpected reply",
    )
    return reply


class Book:
    """Within one task, interventions with identical prefixes share a physical draw."""

    def __init__(self, root: Path, route: str, spec: Data, allowance: int):
        self.folder = root / "calls"
        self.folder.mkdir(exist_ok=True)
        self.route = route
        self.spec = spec
        self.sent = 0
        self.allowance = allowance
        receipts = list(self.folder.glob("*.answer"))
        require(len(receipts) == len(list(self.folder.glob("*.debit"))), "unresolved debit")
        self.count = len(receipts)
        self.tokens = sum(load(p)["reply"].get("total_tokens", 0) for p in receipts)

    def ask(self, group: str, index: int, q: Data) -> Data:
        key = {
            "instance": group,
            "turn": index,
            "question": stamp(q),
            "route": self.route,
            "contract": stamp(self.spec),
        }
        k = stamp(key)
        receipt = self.folder / (k + ".answer")
        debit = self.folder / (k + ".debit")
        if debit.exists():
            require(receipt.exists() and load(debit) == key, "unresolved request")
            old = load(receipt)
            require(old["request"] == k, "receipt mismatch")
            return {**old, "reuse": True}
        require(not receipt.exists(), "orphan receipt")
        require(
            self.sent < self.allowance
            and self.count < self.spec["call_cap"]
            and self.tokens < self.spec["usage_stop"],
            "request limit",
        )
        save(debit, key)
        self.sent += 1
        self.count += 1
        before = perf_counter_ns()
        reply = send(q, self.route)
        result = {
            "request": k,
            "question": key["question"],
            "reply": reply,
            "wall_us": elapsed(before),
            "context": len(q["system"]),
            "instruction_digest": stamp(q["system"]),
        }
        save(receipt, result)
        self.tokens += reply.get("total_tokens", 0)
        return {**result, "reuse": False}
