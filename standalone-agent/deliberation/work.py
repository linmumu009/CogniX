"""Stage ten's JS sandbox and physical workspace, with a new pre-delivery decision."""
from __future__ import annotations

from pathlib import Path

from discovery.record import encode
from engineering.workspace import revision, TOOL_LIMIT
from integrated_agent.controller import Policy, Session
from integrated_agent.runtime import Invalid, Runtime, probe
from integrated_agent.storage import Copy
from integrated_agent.ticket import Surface, Ticket
from .dispatch import Request, ordered
from .loop import Forecast, Task, observed

ENTRY = "port.js"
API = "return load('port.js')(x);"
BASE = {ENTRY: "module.exports = function run(x) { throw Error('not migrated'); };\n"}


def module(body):
    clean = body.strip().replace("\r\n", "\n").replace("\r", "\n")
    return {ENTRY: 'module.exports = function run(x) {\n"use strict";\n' + clean + "\n};\n"}


def bodies(reply):
    plan = reply.get("plan")
    if not isinstance(plan, dict) or set(plan) != {"op", "bodies"} or plan["op"] != "propose":
        return []
    items = plan["bodies"]
    if not isinstance(items, list) or not 1 <= len(items) <= 4:
        return []
    return [
        v
        for v in items
        if isinstance(v, str)
        and 0 < len(v.strip()) <= 8000
        and not any(ord(c) < 32 and c not in "\t\n\r" for c in v)
    ]


class Bench:
    """No reference implementation or grader is installed in this object."""

    def __init__(self, task: Task, runtime=None):
        self.task = task
        self.rt = runtime or Runtime()
        self.versions = {}
        self.cells = 0
        self.binding = task.binding()

    def read(self, version, points):
        files = self.versions[version]
        if revision(files) != version or self.task.binding() != self.binding:
            raise ValueError("stale forecast request")
        try:
            obj = self.rt.compile(files, [ENTRY])
        except Invalid:
            return [{"error": "syntax"} for _ in points]
        out = self.rt.run(obj, [probe(API, x) for x in points])
        if len(out) != len(points):
            raise ValueError("missing observation")
        return out

    def predict(self, proposals, *, parallel=True):
        t = self.task
        known = [r["input"] for r in t.public]
        points = known + [q.point for q in t.offers]

        def stream():
            for body in proposals:
                files = module(body)
                key = revision(files)
                self.versions.setdefault(key, files)
                yield Request(key, self.binding)

        def read(key):
            rows = self.read(key, points)
            return Forecast(key, tuple(rows[: len(known)]), tuple(rows[len(known) :]))

        slate = ordered(stream(), t.binding, read, parallel=parallel, limit=4)
        self.cells += len(slate) * len(points)
        return slate

    def ticket(self, evidence):
        # Immutable examples acquired from this exact version become mandatory.
        points = [r["input"] for r in self.task.public] + [q.point for q in self.task.offers]
        surface = Surface(API, {"enum": points}, [{}], {})
        return Ticket(
            self.task.text + "\nReference revision " + self.binding,
            surface,
            list(self.task.public[2:]) + list(evidence),
            list(self.task.public[:2]),
        )

    def choose_repair(self, proposals, evidence, forbidden):
        points = list(self.task.public) + list(evidence)
        expected = [observed(r["output"]) for r in points]
        checks = []
        for body in proposals:
            files = module(body)
            key = revision(files)
            if key in forbidden or any(c["version"] == key for c in checks):
                continue
            self.versions[key] = files
            actual = self.read(key, [r["input"] for r in points])
            self.cells += len(actual)
            ok = encode(actual) == encode(expected)
            checks.append(dict(version=key, passed=ok, cells=actual))
            if ok:
                return key, checks
        return None, checks

    def deliver(self, folder: Path, choice, evidence, cut=""):
        if self.task.binding() != self.binding or revision(self.versions[choice]) != choice:
            raise ValueError("changed before delivery")
        ticket = self.ticket(evidence)
        copy = Copy(folder, BASE)
        session = Session(
            copy, ticket, self.rt, None, "handoff", 0, policy=Policy(review="off"), cut=cut
        )
        plan = dict(
            op="apply",
            edits=[{"file": 1, "from": 1, "to": 1, "text": self.versions[choice][ENTRY]}],
        )
        while True:
            result = session.invoke(plan)
            if result["status"] not in ("unknown", "written", "absent", "partial"):
                break
            plan, why = session.next(TOOL_LIMIT - len(session.agent.history))
            if why != "reconcile" or plan["op"] not in ("status", "retry", "verify"):
                raise ValueError("invalid write recovery")
        final = copy.finish()
        if (session.space.ready and final != choice) or self.task.binding() != self.binding:
            raise ValueError("stale delivery")
        events = session.space.reviewer.events
        return dict(
            submitted=session.space.ready and not session.error,
            ticket=ticket.binding(),
            version=final,
            status=result["status"],
            io=copy.log,
            actions=session.space.log,
            tests=events,
            observations=sum(e["cells"] for e in events),
        )
