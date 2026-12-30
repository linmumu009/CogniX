"""Actual headless clients with clean homes and only the engineering MCP tool."""

from __future__ import annotations

import json
import secrets
import subprocess
import threading
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Callable, Iterator

from comparison import native, wire
from comparison.broker import contains, native_text
from .runner import Data, ROOT

Dispatch = Callable[[str, Data], Data]
TOOL = "mcp__bench__work"


def prepare(
    client: str, prompt: str, folder: Path, port: int, key: str
) -> tuple[list[str], dict[str, str], Path]:
    command, env, work = native.prepare(client, prompt, folder, port, key)
    home = folder / "home"
    settings = (
        home
        / {"codex": "config.toml", "deepseek": "patch.yml", "zcode": ".zcode/cli/config.json"}[
            client
        ]
    )
    old = json.dumps(str(Path(native.__file__).resolve().with_name("mcp.py")))[1:-1]
    new = json.dumps(str(ROOT / "work_mcp.py"))[1:-1]
    config = settings.read_text("utf8")
    if config.count(old) != 1:
        raise ValueError("missing tool")
    settings.write_text(config.replace(old, new), encoding="utf8")
    return command, env, work


def check_turn(body: Data, prompt: str, last: Data | None) -> str:
    tools = [e.get("function", e).get("name") for e in body.get("tools", [])]
    if tools.count(TOOL) != 1:
        raise ValueError("missing_tool")
    if not contains(body, prompt):
        raise ValueError("missing_ticket")
    if last is not None and not contains(body, wire.encode(last)):
        raise ValueError("missing_receipt")
    return native_text(body)


@contextmanager
def gateway(dispatch: Dispatch, errors: list[str]) -> Iterator[tuple[int, str]]:
    key = secrets.token_hex(16)
    prefix = f"/{key}"
    turn = 0

    class Local(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            pass

        def do_POST(self) -> None:
            nonlocal turn
            try:
                n = int(self.headers.get("Content-Length", "0"))
                path = self.path.split("?")[0]
                if not path.startswith(prefix + "/") or not 0 < n <= 2_000_000:
                    self.send_error(403)
                    return
                body = json.loads(self.rfile.read(n))
                if path == prefix + "/work":
                    data = wire.encode(dispatch("tool", body)).encode()
                    mime = "application/json"
                elif path.endswith(("/responses", "/chat/completions", "/messages")):
                    turn += 1
                    if turn > 12:
                        raise ValueError("turn_limit")
                    reply = dispatch("model", body)
                    build = (
                        wire.responses
                        if path.endswith("/responses")
                        else (wire.chat if path.endswith("/chat/completions") else wire.messages)
                    )
                    data = build(TOOL, reply, body["model"])
                    if b"call_measure" in wire.encode(reply).encode():
                        raise ValueError("reserved_id")
                    data = data.replace(b"call_measure", f"call_work_{turn}".encode())
                    mime = "text/event-stream"
                else:
                    self.send_error(404)
                    return
                self.send_response(200)
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Content-Type", mime)
                self.end_headers()
                self.wfile.write(data)
            except Exception as ex:
                errors.append(type(ex).__name__)
                self.send_error(400, "unavailable request")

    with HTTPServer(("127.0.0.1", 0), Local) as server:
        thread = threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True)
        thread.start()
        try:
            yield server.server_port, key
        finally:
            server.shutdown()
            thread.join()


def run(client: str, prompt: str, dispatch: Dispatch, seconds: float, debug: bool = False) -> Data:
    errors: list[str] = []
    with TemporaryDirectory(prefix="engineering-") as tmp, gateway(dispatch, errors) as (port, key):
        folder = Path(tmp).resolve()
        command, env, work = prepare(client, prompt, folder, port, key)
        try:
            proc = subprocess.run(
                command,
                cwd=work,
                env=env,
                capture_output=True,
                timeout=seconds,
                stdin=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except subprocess.TimeoutExpired:
            return {"exit": 124, "ack": False, "errors": errors}
        final = folder / "home/last.txt"
        answer = (
            final.read_text("utf8") if final.exists() else proc.stdout.decode("utf8", "replace")
        )
        if debug:
            print(
                client,
                "status",
                proc.returncode,
                "stdout length",
                len(answer),
                "stderr length",
                len(proc.stderr),
                flush=True,
            )
        return {"exit": proc.returncode, "ack": answer.strip() == "WORK_COMPLETE", "errors": errors}


def smoke(client: str) -> None:
    prompt = (
        "Maintenance ticket\nRead the two JS files using the single MCP tool, then apply an edit."
    )
    sequence: list[str] = []
    latest: Data | None = None
    rows = [
        {"op": "read"},
        {"op": "apply", "edits": [{"file": 1, "from": 2, "to": 2, "text": "return 'ready';"}]},
    ]

    def local(kind: str, body: Data) -> Data:
        nonlocal latest
        step = len(sequence)
        sequence.append(kind)
        if kind == "model":
            try:
                system = check_turn(body, prompt, latest)
            except Exception as e:
                print(client, "error", type(e).__name__, str(e)[:64], flush=True)
                return {"text": "STOP"}
            print(client, "step", step, "system chars", len(system), flush=True)
            return {"plan": rows[step // 2]} if step < 4 else {"text": "WORK_COMPLETE"}
        if body != {"plan": rows[step // 2]}:
            raise ValueError("different action")
        latest = {
            "ok": True,
            "note": "tick-" + str(step) + "\ncheck 'one' 中文",
            "files": ["1: const z=1;"],
        }
        return latest

    result = run(client, prompt, local, 45, True)
    print(client, result, sequence, flush=True)
    if result != {"exit": 0, "ack": True, "errors": []} or sequence != [
        "model",
        "tool",
        "model",
        "tool",
        "model",
    ]:
        raise ValueError("offline transport failed")


if __name__ == "__main__":
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(smoke, native.CLIENTS))
