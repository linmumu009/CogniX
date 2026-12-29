"""One explicit desktop call per debit. No free text, paths or hidden outcomes in the payload."""

from __future__ import annotations

from pathlib import Path
import os
import re
import subprocess
from typing import Any

from decision_agent.cognix import _runtime, study_connection
from decision_agent.model import parse_json
from inquiry.records import check
from .record import Data, digest, encode, load, packet, reply, save

BRIDGE = Path(__file__).with_name("desktop.cjs")


def connection() -> Data:
    c = study_connection()
    check("route" in c, "desktop unavailable: " + c.get("code", "missing"))
    check(
        c["protocol"] in ("openai-chat", "anthropic-messages", "openai-responses"),
        "unsupported desktop protocol",
    )
    return c


def send(rows: list[list[Any]], route: str) -> Data:
    check(re.fullmatch("[0-9a-f]{64}", route) is not None, "invalid route")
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
    env["DISCOVERY_INPUT"] = encode({"rows": packet(rows), "route": route})
    try:
        cmd = subprocess.run(
            [str(_runtime()), str(BRIDGE)],
            cwd=BRIDGE.parent,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=110,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.TimeoutExpired):
        return {"error": "unresolved"}
    prefix = b"DISCOVERY_RESULT "
    lines = [s[len(prefix) :] for s in cmd.stdout.splitlines() if s.startswith(prefix)]
    if cmd.returncode or len(lines) != 1 or len(lines[0]) > 8192:
        return {"error": "unresolved"}
    try:
        return reply(parse_json(lines[0].decode("utf8")))
    except (ValueError, RecursionError):
        return {"error": "unresolved"}


class Ledger:
    """Single writer. A missing receipt blocks further calls, even after restarting."""

    def __init__(self, root: Path, route: str, contract: str, cap: int, allowance: int):
        check(
            type(allowance) is int and type(cap) is int and 0 <= allowance <= cap <= 40,
            "bad call grant",
        )
        root.mkdir(exist_ok=True, parents=True)
        self.root = root
        self.route = route
        self.limit = allowance
        self.sent = 0
        self.reused = 0
        self.cap = cap
        spec = {"route": route, "contract": contract, "cap": cap}
        if not (root / "terms.json").exists():
            check(
                not any(root.glob("*.debit")) and not any(root.glob("*.reply")),
                "missing ledger terms",
            )
            save(root / "terms.json", spec)
        self._terms = digest(spec)
        check(load(root / "terms.json") == spec, "ledger bound to different connection or terms")
        self.index: dict[str, Data] = {}
        charges = sorted(root.glob("*.debit"))
        check(
            len(charges) == len(list(root.glob("*.reply"))) <= cap,
            "unresolved debit or orphan reply",
        )
        for k, path in enumerate(charges):
            debit = load(path)
            check(
                path.name == f"{k:04}.debit" and debit["id"] not in self.index,
                "bad charge ordering",
            )
            answer = load(path.with_suffix(".reply"))
            check(
                answer["id"] == debit["id"]
                and digest([self._terms, debit, answer["result"]]) == answer["checksum"],
                "changed model receipt",
            )
            self.index[debit["id"]] = reply(answer["result"])

    def ask(self, task: str, ticket: str, rows: list[list[Any]]) -> Data:
        key = digest([task, ticket, packet(rows)])
        if key in self.index:
            self.reused += 1
            return reply(parse_json(encode(self.index[key])))
        check(
            self.sent < self.limit and len(self.index) < self.cap,
            "physical call allowance exhausted",
        )
        prefix = self.root / f"{len(self.index):04}"
        debit = {"id": key, "payload": digest(rows)}
        save(prefix.with_suffix(".debit"), debit)
        self.sent += 1
        answer = reply(send(rows, self.route))
        save(
            prefix.with_suffix(".reply"),
            {"id": key, "result": answer, "checksum": digest([self._terms, debit, answer])},
        )
        self.index[key] = answer
        return reply(parse_json(encode(answer)))
