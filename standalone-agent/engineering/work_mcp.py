"""A single capability, passed to each native CLI with a one-trial local endpoint."""

from __future__ import annotations

import json
import re
import sys
from urllib.request import ProxyHandler, Request, build_opener

DESCRIPTION = (
    "Operate on the numbered JS work copy. Use plan.op=read (all files by default), "
    "apply (line edits, run the full visible suite and submit on success), "
    "edit (line edits and quick checks only), verify (full suite and submit on success), "
    "status (resolve unacknowledged write), or retry (only after absent receipt). "
    "Each edit replaces the inclusive 1-based line range from..to with text. "
    "Omit files and edits where unused. Use exactly one tool call at a time."
)
EDIT = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "file": {"type": "integer"},
        "from": {"type": "integer"},
        "to": {"type": "integer"},
        "text": {"type": "string"},
    },
    "required": ["file", "from", "to", "text"],
}
SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["plan"],
    "properties": {
        "plan": {
            "type": "object",
            "additionalProperties": False,
            "required": ["op"],
            "properties": {
                "op": {
                    "type": "string",
                    "enum": ["read", "apply", "edit", "verify", "status", "retry"],
                },
                "files": {"type": "array", "items": {"type": "integer"}},
                "start": {"type": "integer"},
                "edits": {"type": "array", "items": EDIT},
            },
        }
    },
}
TOOL = {
    "name": "work",
    "description": DESCRIPTION,
    "inputSchema": SCHEMA,
    "annotations": {"readOnlyHint": False, "destructiveHint": False, "openWorldHint": False},
}


def serve(port: int, key: str) -> None:
    if not (1 <= port <= 65535 and re.fullmatch("[a-f0-9]{32}", key)):
        raise ValueError("not a local work session")
    url = f"http://127.0.0.1:{port}/{key}/work"
    client = build_opener(ProxyHandler({}))
    for raw in sys.stdin.buffer:
        obj = json.loads(raw)
        if "id" not in obj:
            continue
        method, params = obj.get("method"), obj.get("params", {})
        result = {}
        if method == "initialize":
            result = {
                "protocolVersion": params.get("protocolVersion", "2025-03-26"),
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "bench", "version": "6.0.0"},
            }
        elif method == "tools/list":
            result = {"tools": [TOOL]}
        elif method == "tools/call" and params.get("name") == "work":
            payload = json.dumps(params.get("arguments", {})).encode()
            with client.open(
                Request(url, payload, {"Content-Type": "application/json"}), timeout=24
            ) as res:
                result = {"content": [{"type": "text", "text": res.read(250000).decode("utf8")}]}
        elif method in ("resources/list", "resources/templates/list", "prompts/list"):
            result = {
                {
                    "resources/list": "resources",
                    "resources/templates/list": "resourceTemplates",
                    "prompts/list": "prompts",
                }[method]: []
            }
        answer = {"jsonrpc": "2.0", "id": obj["id"]}
        if result or method == "ping":
            answer["result"] = result
        else:
            answer["error"] = {"code": -32601, "message": "unavailable method"}
        print(json.dumps(answer, ensure_ascii=True, separators=(",", ":")), flush=True)


if __name__ == "__main__":
    serve(int(sys.argv[1]), sys.argv[2])
