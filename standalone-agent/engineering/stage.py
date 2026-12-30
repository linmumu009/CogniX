"""One stage ends on a receipt from a real workspace operation, never a claim in prose."""

from __future__ import annotations

from time import perf_counter_ns
from typing import Protocol
from discovery.record import digest
from .agent import Agent
from .bridge import question
from .native import check_turn, run
from .runner import Data
from .workspace import Workspace, TOOL_LIMIT

CLIENTS = ("independent", "codex", "deepseek", "zcode")
SECONDS = 420


class Source(Protocol):
    def ask(self, run: str, stage: int, index: int, q: Data) -> Data:
        ...


class Stage:
    def __init__(self, workspace: Workspace, source: Source, key: str, limit: int):
        self.space = workspace
        self.source = source
        self.key = key
        self.limit = limit
        self.calls: list[Data] = []
        self.agent = Agent(workspace.inline)
        self.pending: Data | None = None
        self.error = ""
        self.steps: list[str] = []
        self.start = perf_counter_ns()

    def expired(self) -> bool:
        return perf_counter_ns() - self.start >= SECONDS * 1_000_000_000

    def ask(self, system: str) -> Data:
        if self.error or self.space.ready:
            raise ValueError("closed")
        if len(self.calls) >= self.limit:
            self.error = "call_cap"
            return {}
        if len(self.agent.history) >= TOOL_LIMIT or self.expired():
            self.error = "time" if self.expired() else "tool_cap"
            return {}
        q = question(self.space.prompt, self.agent.history, system)
        record = self.source.ask(self.key, self.space.stage, len(self.calls), q)
        self.calls.append({**record, "at": len(self.agent.history)})
        reply = record["reply"]
        if self.expired():
            self.error = "time"
        elif "plan" not in reply:
            self.error = reply.get("error") or reply.get("end") or "format"
        return {} if self.error else reply["plan"]

    def invoke(self, command: Data) -> Data:
        if self.expired():
            self.error = "time"
            return {"status": "time"}
        out = self.space.use(command)
        self.agent.receive(command, out)
        return out

    def autonomous(self, local: bool = True) -> None:
        while not self.error and not self.space.ready:
            left = TOOL_LIMIT - len(self.agent.history)
            if left <= 0:
                self.error = "tool_cap"
                break
            op = self.agent.next(left) if local else "model"
            if op == "stop":
                self.error = "tool_cap"
                break
            plan = self.ask("") if op == "model" else {"op": op}
            if not self.error:
                self.invoke(plan)

    def native(self, kind: str, body: Data) -> Data:
        self.steps.append(kind)
        try:
            if kind == "tool":
                if (
                    self.pending is None
                    or self.error
                    or digest(body) != digest({"plan": self.pending})
                ):
                    raise ValueError("tool_mismatch")
                command, self.pending = self.pending, None
                return self.invoke(command)
            if self.error:
                return {"text": "STOP"}
            last = self.agent.history[-1][1] if self.agent.history else None
            system = check_turn(body, self.space.prompt, last)
            if self.pending is not None:
                raise ValueError("missing_action")
            if self.space.ready:
                # All arms stop at the submitted tool receipt. This acknowledges
                # transport only; no model call and no fabricated repair.
                return {"text": "WORK_COMPLETE"}
            plan = self.ask(system)
            if self.error:
                return {"text": "STOP"}
            self.pending = plan
            return {"plan": plan}
        except (ValueError, KeyError, TypeError) as ex:
            allowed = {
                "missing_tool",
                "missing_receipt",
                "missing_ticket",
                "missing_action",
                "tool_mismatch",
            }
            self.error = self.error or (str(ex) if str(ex) in allowed else "invalid_exchange")
            return {"text": "STOP"} if kind == "model" else {"status": "rejected"}

    def play(self, client: str) -> Data:
        info = None
        if client in ("independent", "plain"):
            self.autonomous(local=client == "independent")
        else:
            info = run(client, self.space.prompt, self.native, SECONDS)
            if not self.error and (info["exit"] or not info["ack"] or info["errors"]):
                self.error = "timeout" if info["exit"] == 124 else "client"
        if self.expired() and not self.error:
            self.error = "time"
        return {
            "elapsed_us": (perf_counter_ns() - self.start) // 1000,
            "calls": self.calls,
            "wire": self.steps,
            "client": info,
            "decisions": self.agent.choices,
            "error": self.error or ("" if self.space.ready else "not_submitted"),
        }
