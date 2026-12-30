"""Common file, test, handoff, and reconciliation contract for all contenders."""

from __future__ import annotations

from pathlib import Path
import re
import os
from decision_agent.model import parse_json
import subprocess
import sys
from time import perf_counter_ns

from discovery.record import digest, encode
from .runner import Data, ROOT, failures, minimal_env, run_tests

TOOL_LIMIT = 9
GUIDE = """Maintenance ticket
The only workspace is MCP bench work (mcp__bench__work); no shell, native file tools or external services. Use one call per turn. Edit the actual copy through this tool. Public tests are fixed; additional unseen tests will check the ticket and compatibility.
Use {"plan":{"op":"read"}} for all current files or add "files":[1] inside plan. Long views mark gaps; use read with files:[1] and start:120 to see from line 120. Lines are numbered from 1. For the shortest path send {"plan":{"op":"apply","edits":[{"file":1,"from":3,"to":4,"text":"replacement source"}]}}. Each edit replaces complete lines from..to inclusive in the SAME current snapshot. Omit line numbers from text. Use newlines within text, empty text to delete, to=from-1 to insert before from. No overlapping edits. Multiple files and edits may be combined in one call.
apply writes, runs all visible tests and submits automatically if green. If tests fail the edits remain in the copy, read current lines as needed. edit writes with quick tests only. verify runs all visible tests and submits on success. If a write result is unknown call status before any further edit. If status says absent, retry resends that exact batch. If written, verify. No prose answer can apply changes. Only use STOP if you cannot continue. Preserve all unspecified behaviour.
"""


def view(files: dict[str, str], ids: list[int], offset: int = 1) -> str:
    """Stay below the native MCP result clipping observed during preflight."""
    blocks = []
    for j, (name, code) in enumerate(files.items(), 1):
        if j in ids:
            rows = [f"{k}|{v}" for k, v in enumerate(code.splitlines(), 1)]
            blocks.append((f"{j} {name} ({len(rows)} lines)", rows))
    out = []
    # Allocate slack from a short sibling file to the longer one.
    sizes = [sum(len(v) + 1 for v in rows[offset - 1 :]) for _, rows in blocks]
    for i, (title, rows) in enumerate(blocks):
        limit = 8500 - sum(min(s, 4250) for j, s in enumerate(sizes) if j != i)
        out.append(title)
        if sizes[i] <= limit:
            out.extend(rows[offset - 1 :])
            continue
        tail = rows[-5:]
        remaining = limit - sum(len(v) + 1 for v in tail) - 90
        for n in range(offset - 1, len(rows) - len(tail)):
            remaining -= len(rows[n]) + 1
            if remaining < 0:
                out.append(
                    f"[lines {n+1}..{len(rows)-len(tail)} omitted, use read with start={n+1}]"
                )
                break
            out.append(rows[n])
        out.extend(tail)
    return "\n".join(out)


def revision(files: dict[str, str]) -> str:
    return digest(list(files.items()))


def patch(files: dict[str, str], edits: object) -> dict[str, str]:
    if not isinstance(edits, list) or not 1 <= len(edits) <= 16:
        raise ValueError("need_1_to_16_edits")
    names = list(files)
    out = files.copy()
    changes: dict[int, list[tuple[int, int, str]]] = {}
    for e in edits:
        if not isinstance(e, dict) or set(e) != {"file", "from", "to", "text"}:
            raise ValueError("expected_file_from_to_text")
        j, a, b, s = e["file"], e["from"], e["to"], e["text"]
        if not all(type(v) is int for v in (j, a, b)) or not 1 <= j <= len(files):
            raise ValueError("unknown_numbered_file_or_range")
        if (
            not isinstance(s, str)
            or len(s) > 14500
            or any(ord(c) < 32 and c not in "\t\r\n" for c in s)
        ):
            raise ValueError("bad_source")
        try:
            s.encode("utf8")
        except UnicodeError:
            raise ValueError("invalid_unicode") from None
        changes.setdefault(j, []).append((a, b, s.replace("\r\n", "\n").replace("\r", "\n")))
    for j, rows in changes.items():
        name = names[j - 1]
        lines = files[name].splitlines()
        upper = len(lines) + 2
        for a, b, text in sorted(rows, reverse=True):
            if not 1 <= a <= b + 1 <= len(lines) + 1 or a >= upper or b >= upper:
                raise ValueError("range_or_overlap_read_latest")
            lines[a - 1 : b] = text.splitlines()
            upper = a
        new = "\n".join(lines) + "\n"
        if len(new) > 42000:
            raise ValueError("file_too_large")
        out[name] = new
    if revision(out) == revision(files):
        raise ValueError("no_change")
    return out


def write(work: Path, files: dict[str, str], cut: str) -> bool:
    if cut and (cut not in ("before", "after") or len(files) != 1):
        raise ValueError("invalid interruption")
    proc = subprocess.run(
        [sys.executable, "-I", "-B", "-S", str(ROOT / "write.py")],
        cwd=work,
        input=encode({"files": files, "cut": cut}).encode(),
        env=minimal_env(),
        capture_output=True,
        timeout=10,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if proc.returncode != (82 if cut else 0):
        raise RuntimeError("unexpected write outcome")
    return not cut


class Workspace:
    def __init__(self, folder: Path, initial: dict[str, str], cut: str = ""):
        if not initial or any(not re.fullmatch(r"[a-z-]+\.(?:js|cjs)", key) for key in initial):
            raise ValueError("bad work filenames")
        self.folder = folder
        self.keys = list(initial)
        self.ids = list(range(1, len(initial) + 1))
        for k, v in initial.items():
            with (folder / k).open("xb") as f:
                f.write(v.encode("utf8"))
        self.cut = cut
        self.pending: Data = {}
        self.events: list[Data] = []
        self.ready = False
        self.blocked_rewrites = 0
        self.public: dict[str, str] = {}
        self.quick: dict[str, str] = {}

    def files(self) -> dict[str, str]:
        return {k: (self.folder / k).read_text(encoding="utf8") for k in self.keys}

    def start(
        self,
        index: int,
        request: str,
        quick: dict[str, str],
        visible: dict[str, str],
        inline: bool,
        calls: int,
    ) -> str:
        if self.pending or index and not self.ready:
            raise ValueError("cannot retire unconfirmed work")
        self.ready = False
        self.stage = index
        self.public = visible
        self.quick = quick
        self.start_at = len(self.events)
        files = self.files()
        self.original = revision(files)
        self.contract = digest([index, request, visible, self.original])
        manifest = [
            f"{i} {k} ({len(s.splitlines())} lines)" for i, (k, s) in enumerate(files.items(), 1)
        ]
        self.prompt = (
            GUIDE
            + f"Scope {index+1}. Up to {calls} model calls and {TOOL_LIMIT} workspace commands. "
            + "\n".join(manifest)
            + "\n"
            + request
            + "\nVisible tests: "
            + ", ".join(visible)
            + "\n"
        )
        if inline:
            self.prompt += "Current files:\n" + view(files, self.ids)
        self.inline = inline
        return self.prompt

    def check(self, full: bool) -> Data:
        files = self.files()
        suite = self.public if full else self.quick
        bad = failures(run_tests(files, suite))
        changed = revision(files) != self.original
        self.ready = full and changed and not bad
        return {
            "status": "submitted"
            if self.ready
            else ("failed" if bad else "needs_full_verification"),
            "failed": bad,
            "count": len(suite),
            "changed": changed,
        }

    def _write(self, after: dict[str, str], full: bool) -> Data:
        before = self.files()
        changed = {k: v for k, v in after.items() if before[k] != v}
        self.pending = {
            "base": revision(before),
            "target": revision(after),
            "body": after,
            "full": full,
        }
        # Retain enough information to resolve the attempt after the writer exits.
        record = self.folder / "intent.json"
        with record.open("wb") as file:
            file.write(encode(self.pending).encode())
            file.flush()
            os.fsync(file.fileno())
        cut, self.cut = self.cut, ""
        if not write(self.folder, changed, cut):
            self.pending = {"unknown": True}
            return {"status": "unknown", "next": "status"}
        if revision(self.files()) != self.pending["target"]:
            raise RuntimeError("write not confirmed")
        self.pending = {}
        return self.check(full)

    def _do(self, plan: Data) -> Data:
        if set(plan) - {"op", "files", "edits", "start"}:
            raise ValueError("unknown_fields")
        op = plan.get("op")
        if self.pending.get("unknown"):
            if op != "status":
                if op in ("apply", "edit", "retry"):
                    self.blocked_rewrites += 1
                raise ValueError("unknown_write_query_status_first")
            data = parse_json((self.folder / "intent.json").read_text("utf8"))
            current = revision(self.files())
            if current == data["target"]:
                self.pending = {}
                return {"status": "written", "next": "verify"}
            if current != data["base"] or revision(data["body"]) != data["target"]:
                raise ValueError("incompatible_copy")
            self.pending = data
            return {"status": "absent", "next": "retry"}
        if self.pending:
            if op != "retry":
                raise ValueError("confirmed_absent_use_retry")
            return self._write(self.pending["body"], True)
        if op == "read":
            ids = plan.get("files", self.ids)
            if ids == []:
                ids = self.ids
            if not isinstance(ids, list) or not all(type(j) is int and j in self.ids for j in ids):
                raise ValueError("read_by_file_number")
            start = plan.get("start", 1)
            if type(start) is not int or not 1 <= start <= 5000:
                raise ValueError("bad_first_line")
            return {"status": "read", "source": view(self.files(), ids, start)}
        if op == "verify":
            return self.check(True)
        if op in ("apply", "edit"):
            return self._write(patch(self.files(), plan.get("edits")), op == "apply")
        raise ValueError("no_such_operation_or_nothing_in_flight")

    def use(self, plan: Data) -> Data:
        if self.ready or len(self.events) - self.start_at >= TOOL_LIMIT:
            raise ValueError("workspace closed")
        start = perf_counter_ns()
        old = revision(self.files())
        try:
            result = self._do(plan)
        except ValueError as e:
            result = {"status": "rejected", "reason": str(e)[:90]}
        after = revision(self.files())
        reply = {**result, "revision": "unknown" if self.pending.get("unknown") else after[:12]}
        self.events.append(
            {
                "stage": self.stage,
                "contract": self.contract,
                "plan": plan,
                "before": old,
                "after": after,
                "reply": digest(reply),
                "status": reply["status"],
                "details": {k: v for k, v in reply.items() if k != "source"},
                "us": (perf_counter_ns() - start) // 1000,
            }
        )
        return reply
