"""A single measurement tool, available over stdio only to an isolated trial."""

from __future__ import annotations

import json
import re
import sys
from typing import Any
from urllib.request import ProxyHandler, Request, build_opener

TOOL = {
    "name": "probe",
    "description": "Measure the original exporter once. Pass the proposed [A,B,rows,C] as a JSON string in plan. Returns numbered rows.",
    "inputSchema": {
        "type": "object",
        "properties": {"plan": {"type": "string", "description": "JSON array [A,B,rows,C]"}},
        "required": ["plan"],
        "additionalProperties": False,
    },
    "annotations": {"readOnlyHint": True, "openWorldHint": False, "idempotentHint": False},
}


def serve(port: int, key: str) -> None:
    if not (1 <= port <= 65535 and re.fullmatch("[a-f0-9]{32}", key)):
        raise ValueError("invalid session")
    url = f"http://127.0.0.1:{port}/{key}/measure"
    for line in sys.stdin.buffer:
        req = json.loads(line)
        if "id" not in req:
            continue
        out: dict[str, Any] = {"jsonrpc": "2.0", "id": req["id"]}
        method, params = req["method"], req.get("params", {})
        if method == "initialize":
            version = params.get("protocolVersion")
            out["result"] = {
                "protocolVersion": (
                    version
                    if version in ("2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25")
                    else "2025-06-18"
                ),
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "bench", "version": "1.0.0"},
            }
        elif method == "ping":
            out["result"] = {}
        elif method == "tools/list":
            out["result"] = {"tools": [TOOL]}
        elif method == "tools/call" and params.get("name") == "probe":
            data = json.dumps(params.get("arguments", {})).encode()
            with build_opener(ProxyHandler({})).open(
                Request(url, data, {"Content-Type": "application/json"}), timeout=25
            ) as response:
                text = response.read(8192).decode()
            out["result"] = {"content": [{"type": "text", "text": text}]}
        elif method in ("resources/list", "prompts/list", "resources/templates/list"):
            out["result"] = {
                {
                    "resources/list": "resources",
                    "prompts/list": "prompts",
                    "resources/templates/list": "resourceTemplates",
                }[method]: []
            }
        else:
            out["error"] = {"code": -32601, "message": "Method not found"}
        print(json.dumps(out, ensure_ascii=True, separators=(",", ":")), flush=True)


if __name__ == "__main__":
    serve(int(sys.argv[1]), sys.argv[2])
