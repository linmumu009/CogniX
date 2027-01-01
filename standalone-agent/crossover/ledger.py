"""A private, single-campaign connection book. Only the desktop resolves a key."""
from __future__ import annotations
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from threading import Lock
from time import perf_counter_ns

from decision_agent.cognix import _exchange, _runtime
from decision_agent.model import parse_json
from discovery.record import digest, encode, load, save
from engineering.bridge import safe
from .protocol import MODELS, check

ROOT = Path(__file__).resolve().parent
LIVE = ROOT.parent / "runs/crossover-01"


def connections(models):
    result = {}
    for m in models:
        check(m in MODELS, "unsupported model")
        meta = _exchange(["aliyun", m], study=True)
        check(meta.get("model") == m and meta.get("provider") == "aliyun" and
              meta.get("protocol") == "openai-responses" and meta.get("route"),
              "saved desktop route unavailable")
        result[m] = meta["route"]
    return result


def send(model, route, q):
    env = {k:v for k, v in os.environ.items() if k.upper() in {
        "APPDATA", "LOCALAPPDATA", "USERPROFILE", "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE",
        "TEMP", "TMP", "TMPDIR", "HOME", "USER", "USERNAME", "LANG", "PATH",
    }}
    with TemporaryDirectory() as tmp:
        p = Path(tmp) / "input.json"
        save(p, dict(model=model, route=route, request=q))
        env["CROSSOVER_INPUT"] = str(p)
        try:
            proc = subprocess.run([str(_runtime()), str(ROOT / "desktop.cjs")],
                cwd=ROOT, env=env, timeout=170, stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except (OSError, subprocess.TimeoutExpired):
            return {"error": "unresolved"}
    lines = [line.removeprefix(b"CROSSOVER_RESULT ") for line in proc.stdout.splitlines()
             if line.startswith(b"CROSSOVER_RESULT ")]
    if proc.returncode or len(lines) != 1 or len(lines[0]) > 100000:
        return {"error":"bridge"}
    try:
        reply = parse_json(lines[0].decode("utf8"))
        if isinstance(reply, dict) and safe(reply) and set(reply) <= {
            "data", "wire", "reported", "tokens", "cached", "reasoning",
            "ms", "input", "output", "error",
        }:
            return reply
    except (UnicodeError, ValueError, RecursionError):
        pass
    return {"error":"redacted"}


class Ledger:
    def __init__(self, root, seal, routes, cap, transport=send):
        self.root = root
        self.cap = cap
        self.routes = routes
        self.transport = transport
        self.lock = Lock()
        self.binding = digest(dict(protocol=seal, routes=routes, cap=cap))
        self.folder = root / "calls"
        self.folder.mkdir(exist_ok=True, parents=True)
        files = list(self.folder.glob("*.debit"))
        self.count = len(files)
        self.tokens = 0
        check(self.count <= cap and self.count == len(list(self.folder.glob("*.reply"))),
              "unresolved debit or orphan receipt; no resending")
        for f in files:
            d = load(f)
            r = load(f.with_suffix(".reply"))
            check(r["debit"] == d and d["binding"] == self.binding, "different route or seal")
            self.tokens += r["reply"].get("tokens", 0)

    def ask(self, trial, number, q):
        check(safe(q) and len(encode(q)) < 80000 and number in (0, 1), "invalid dispatch")
        uid = trial["id"]
        check(len(uid)==32 and set(uid) <= set("0123456789abcdef"), "invalid opaque id")
        name = self.folder / f"{uid}-{number}"
        debit = dict(binding=self.binding, id=uid, model=trial["model"], turn=number,
                     request=digest(q))
        path, receipt = name.with_suffix(".debit"), name.with_suffix(".reply")
        with self.lock:
            if path.exists():
                row = load(receipt)
                check(load(path) == row["debit"] == debit, "different paid attempt")
                return dict(request=debit["request"], reply=row["reply"], us=row["us"])
            check(not receipt.exists() and self.count < self.cap, "budget exhausted")
            save(path, debit)
            self.count += 1
        start = perf_counter_ns()
        reply = self.transport(trial["model"], self.routes[trial["model"]], q)
        us = (perf_counter_ns() - start)//1000
        with self.lock:
            save(receipt, dict(debit=debit, reply=reply, us=us))
            self.tokens += reply.get("tokens", 0)
        return dict(request=debit["request"], reply=reply, us=us)
