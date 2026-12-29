"""Translate the one admissible tool and final text to the clients' stream formats."""

from __future__ import annotations

import json
import secrets
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any, Callable, Iterator

Data = dict[str, Any]
Handler = Callable[[str, Data], Data]


def encode(x: Any) -> str:
    return json.dumps(x, separators=(",", ":"), ensure_ascii=False)


def probe_name(body: Data) -> str:
    found = []
    for tool in body.get("tools", []):
        name = tool.get("function", tool).get("name", "")
        if name.lower().endswith("__probe") or name == "probe":
            found.append(name)
    if len(found) != 1:
        raise ValueError("probe_not_unique")
    return str(found[0])


def chat(name: str, reply: Data, model: str) -> bytes:
    base = {
        "id": "chatcmpl-field",
        "object": "chat.completion.chunk",
        "created": int(time.time()),
        "model": model,
    }
    if "plan" in reply:
        delta = {
            "tool_calls": [
                {
                    "index": 0,
                    "id": "call_measure",
                    "type": "function",
                    "function": {"name": name, "arguments": encode(reply)},
                }
            ]
        }
        finish = "tool_calls"
    else:
        delta = {"content": reply["text"]}
        finish = "stop"
    rows = [
        encode({**base, "choices": [{"index": 0, "delta": part, "finish_reason": reason}]})
        for part, reason in [
            ({"role": "assistant", "content": ""}, None),
            (delta, None),
            ({}, finish),
        ]
    ]
    return "".join("data: " + s + "\n\n" for s in [*rows, "[DONE]"]).encode()


def messages(name: str, reply: Data, model: str) -> bytes:
    tool = "plan" in reply
    block = (
        {"type": "tool_use", "id": "call_measure", "name": name, "input": {}}
        if tool
        else {"type": "text", "text": ""}
    )
    delta = (
        {"type": "input_json_delta", "partial_json": encode(reply)}
        if tool
        else {"type": "text_delta", "text": reply["text"]}
    )
    events: list[Data] = [
        {
            "type": "message_start",
            "message": {
                "id": "msg_" + secrets.token_hex(6),
                "model": model,
                "type": "message",
                "role": "assistant",
                "content": [],
                "stop_reason": None,
                "stop_sequence": None,
                "usage": {"input_tokens": 0, "output_tokens": 0},
            },
        },
        {"type": "content_block_start", "index": 0, "content_block": block},
        {"type": "content_block_delta", "index": 0, "delta": delta},
        {"type": "content_block_stop", "index": 0},
        {
            "type": "message_delta",
            "delta": {"stop_reason": "tool_use" if tool else "end_turn", "stop_sequence": None},
            "usage": {"output_tokens": 0},
        },
        {"type": "message_stop"},
    ]
    return "".join("event: " + x["type"] + "\ndata: " + encode(x) + "\n\n" for x in events).encode()


def responses(name: str, reply: Data, model: str) -> bytes:
    base = {
        "id": "resp_" + secrets.token_hex(8),
        "object": "response",
        "created_at": int(time.time()),
        "status": "in_progress",
        "model": model,
        "output": [],
    }
    events: list[Data] = []

    def emit(what: str, **details: Any) -> None:
        events.append({"type": "response." + what, "sequence_number": len(events), **details})

    emit("created", response=base)
    emit("in_progress", response=base)
    if "plan" in reply:
        args = encode(reply)
        item: Data = {
            "id": "fc_probe",
            "type": "function_call",
            "call_id": "call_measure",
            "name": name,
            "arguments": args,
            "status": "completed",
        }
        emit(
            "output_item.added",
            output_index=0,
            item={**item, "status": "in_progress", "arguments": ""},
        )
        emit("function_call_arguments.delta", item_id=item["id"], output_index=0, delta=args)
        emit("function_call_arguments.done", item_id=item["id"], output_index=0, arguments=args)
    else:
        part = {"type": "output_text", "text": reply["text"], "annotations": []}
        item = {
            "id": "msg_final",
            "type": "message",
            "role": "assistant",
            "status": "completed",
            "content": [part],
        }
        emit(
            "output_item.added",
            output_index=0,
            item={**item, "status": "in_progress", "content": []},
        )
        indices = {"output_index": 0, "content_index": 0, "item_id": item["id"]}
        emit("content_part.added", **indices, part={**part, "text": ""})
        emit("output_text.delta", **indices, delta=reply["text"])
        emit("output_text.done", **indices, text=reply["text"])
        emit("content_part.done", **indices, part=part)
    emit("output_item.done", output_index=0, item=item)
    emit("completed", response={**base, "output": [item], "status": "completed"})
    return "".join("event: " + x["type"] + "\ndata: " + encode(x) + "\n\n" for x in events).encode()


@contextmanager
def gateway(handle: Handler, *, debug: bool = False) -> Iterator[tuple[int, str]]:
    key = secrets.token_hex(16)

    class Local(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            pass

        def do_POST(self) -> None:
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not self.path.startswith("/" + key + "/") or not 1 <= length <= 2_000_000:
                    self.send_error(403)
                    return
                body = json.loads(self.rfile.read(length))
                if self.path == f"/{key}/measure":
                    content = encode(handle("measure", body)).encode()
                    mime = "application/json"
                elif self.path.split("?")[0].endswith(
                    ("/responses", "/chat/completions", "/messages")
                ):
                    if debug:
                        print(
                            "request",
                            self.path.split("/")[-1],
                            list(body),
                            len(body.get("tools", [])),
                            [
                                t.get("function", t).get("name")
                                for t in body.get("tools", [])
                                if "probe" in str(t).lower()
                            ][:8],
                            "roles",
                            [
                                (v.get("type"), v.get("role"), len(str(v)))
                                for v in body.get("input", body.get("messages", []))
                                if isinstance(v, dict)
                            ][:18],
                            flush=True,
                        )
                    tool = probe_name(body)
                    reply = handle("model", body)
                    build = (
                        responses
                        if self.path.endswith("/responses")
                        else (chat if self.path.endswith("/chat/completions") else messages)
                    )
                    content = build(tool, reply, body["model"])
                    mime = "text/event-stream"
                else:
                    self.send_error(404)
                    return
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                self.wfile.write(content)
            except Exception as exc:
                if debug:
                    print("provider", type(exc).__name__, str(exc)[:90], flush=True)
                self.send_error(400, "invalid trial request")

    with HTTPServer(("127.0.0.1", 0), Local) as httpd:
        thread = threading.Thread(target=httpd.serve_forever, args=(0.05,), daemon=True)
        thread.start()
        try:
            yield httpd.server_port, key
        finally:
            httpd.shutdown()
            thread.join()
