"""Controller for real proposals. The benchmark is a caller of this module, never its input."""
from __future__ import annotations
from dataclasses import dataclass, replace
from time import perf_counter_ns
from discovery.record import digest
from engineering.agent import decide
from engineering.bridge import question
from engineering.stage import Stage, SECONDS
from engineering.workspace import TOOL_LIMIT, revision
from .tool import SCHEMA, DESCRIPTION
from .transport import run
from .work import Workspace


@dataclass(frozen=True)
class Policy:
    opening: bool = True
    resume: bool = True
    recheck: bool = True
    refresh: bool = True
    compact: bool = True
    repair: bool = True
    review: str = "contrast"
    parallel: bool = True


FULL = Policy()
MANUAL = Policy(False, False, False, False, False, True, "visible", True)
POLICIES = {
    "independent": FULL,
    "no-opening": replace(FULL, opening=False),
    "no-resume": replace(FULL, resume=False),
    "no-recheck": replace(FULL, recheck=False),
    "no-refresh": replace(FULL, refresh=False),
    "no-compact": replace(FULL, compact=False),
    "no-repair": replace(FULL, repair=False),
    "no-review": replace(FULL, review="off"),
    "fixed": replace(FULL, review="fixed"),
    "serial": replace(FULL, parallel=False),
    "plain": MANUAL,
    "minimal": replace(MANUAL, opening=True, resume=True),
}


class Session(Stage):
    def __init__(
        self, copy, ticket, runtime, source, key, limit, *, policy=FULL, opening=False, cut=""
    ):
        space = Workspace(
            copy,
            ticket,
            runtime,
            opening=opening,
            cut=cut,
            default=policy.review,
            parallel=policy.parallel,
        )
        super().__init__(space, source, key, limit)
        self.policy = policy
        self.stamps = []
        self.from_model = []
        self.pending_plan = False

    def invoke(self, command):
        old = revision(self.space.copy.current)
        result = super().invoke(command)
        self.stamps.append(old)
        self.from_model.append(self.pending_plan)
        self.pending_plan = False
        return result

    def context(self):
        live = revision(self.space.copy.current)
        drop = self.policy.compact and live != self.space.initial
        history = []
        for sig, (op, reply) in zip(self.stamps, self.agent.history, strict=True):
            if drop and sig != live and reply["status"] in ("read", "search"):
                continue
            history.append((op, reply))
        prompt = self.space.task if drop else self.space.prompt
        return prompt, history

    def ask(self, system):
        if self.error or self.space.ready:
            raise ValueError("closed")
        if len(self.calls) >= self.limit:
            self.error = "call_cap"
            return {}
        if self.expired() or len(self.agent.history) >= TOOL_LIMIT:
            self.error = "time" if self.expired() else "tool_cap"
            return {}
        prompt, history = self.context()
        q = question(prompt, history, system)
        q.update(schema=SCHEMA, description=DESCRIPTION)
        record = self.source.ask(self.key, self.space.stage, len(self.calls), q)
        self.calls.append({**record, "at": len(self.agent.history), "kept": len(history)})
        reply = record["reply"]
        if self.expired():
            self.error = "time"
        elif "plan" not in reply:
            self.error = reply.get("error") or reply.get("end") or "format"
        self.pending_plan = not self.error
        return {} if self.error else reply["plan"]

    def next(self, left):
        space = self.space
        prior = self.agent.history
        state = space.state
        p = self.policy
        if state in ("written", "absent", "partial", "unknown") and p.resume:
            decision = decide("absent" if state == "partial" else state, True, left)
            return dict(op=decision["choice"]), "reconcile"
        if not prior and space.stage and p.recheck:
            return dict(op="verify"), "revalidate"
        if not prior and not space.inline and p.opening:
            return dict(op="read"), "locate"
        if prior and prior[-1][1]["status"] == "failed":
            if not p.repair and space.latest:
                return dict(op="hold"), "no-repair"
            if p.refresh and left > 1:
                if not space.latest:
                    if p.opening and not space.inline:
                        return dict(op="read"), "locate"
                else:
                    return dict(op="read", files=space.latest[:4]), "refresh"
        return dict(op="model"), "propose"

    def autonomous(self, local=True):
        while not self.error and not self.space.ready:
            left = TOOL_LIMIT - len(self.agent.history)
            if left <= 0:
                self.error = "tool_cap"
                break
            plan, why = self.next(left)
            self.agent.choices.append(dict(choice=plan["op"], why=why, left=left))
            if plan["op"] in ("hold", "stop"):
                self.error = "held" if plan["op"] == "hold" else "tool_cap"
                break
            if plan["op"] == "model":
                plan = self.ask("")
            if not self.error:
                self.invoke(plan)

    def play(self, client="independent"):
        info = None
        if client in ("codex", "deepseek", "zcode"):
            info = run(client, self.space.prompt, self.native, SECONDS)
            if not self.error and (info["exit"] or not info["ack"] or info["errors"]):
                self.error = "timeout" if info["exit"] == 124 else "client"
        else:
            self.autonomous()
        if self.expired() and not self.error:
            self.error = "time"
        return self.record(info)

    def record(self, info):
        return dict(
            elapsed_us=(perf_counter_ns() - self.start) // 1000,
            calls=self.calls,
            wire=self.steps,
            client=info,
            decisions=self.agent.choices,
            error=self.error or ("" if self.space.ready else "not_submitted"),
            actions=self.space.log,
            model_actions=self.from_model,
            tests=self.space.reviewer.events,
            prompt=digest(self.space.prompt),
            authority=self.space.binding,
            base=self.space.initial,
            version=revision(self.space.copy.current),
            ready=self.space.ready,
        )
