"""Model actions, independent observations and a host-controlled delivery gate."""
from __future__ import annotations

from copy import deepcopy
import os
from pathlib import Path

from deliberation.dispatch import Request, ordered
from deliberation.loop import Forecast, observed
from deliberation.work import Bench, module
from discovery.record import digest, encode, save
from engineering.workspace import revision
from .protocol import Contract, request, validate


class Hold(Exception):
    """Further edits cannot authorize the missing evidence."""


class Agent:
    def __init__(self, contract: Contract, allowed, lookup, folder, *, runtime=None):
        self.contract = contract
        self.binding = contract.binding()
        self.allowed, self.lookup = allowed, lookup
        self.folder = Path(folder)
        self.bench = Bench(contract.task, runtime)
        self.current = ""
        self.cache = {}
        self.facts = []
        self.history = []
        self.credits = contract.budget
        self.lookups = 0
        self.cells = 0
        self.log = None

    def emit(self, event, **fields):
        self.log.write(encode(dict(event=event, **fields)) + "\n")
        self.log.flush()
        os.fsync(self.log.fileno())

    def check_scope(self):
        if self.binding != self.contract.binding():
            raise Hold("contract_changed")

    def forecasts(self, bodies, points):
        versions = []
        for body in bodies:
            if body:
                files = module(body)
                v = revision(files)
                self.bench.versions[v] = files
                versions.append(v)
        scope = digest([self.binding, points])

        def run(version):
            return Forecast(version, (), tuple(self.bench.read(version, points)))

        slate = ordered((Request(v, scope) for v in versions),
                        lambda: digest([self.contract.binding(), points]), run)
        self.cells += len(slate) * len(points)
        self.emit("predict", scope=scope, inputs=points,
                  predictions=[dict(version=f.version, cells=f.cells) for f in slate])
        return slate

    def collect(self, name, point):
        key = (name, point["s"])
        if key in self.cache:
            return self.cache[key]
        self.credits -= 1
        control = self.contract.task.public[0]
        answers = []
        self.emit("reserve", source=name, input=point, remaining=self.credits)
        for x in (point, control["input"], point):
            self.check_scope()
            self.lookups += 1
            try:
                tag, y = self.lookup(name, deepcopy(x))
            except (TimeoutError, OSError, KeyError, ValueError) as exc:
                raise Hold("source_unavailable") from exc
            self.check_scope()
            if tag != self.contract.sources[name]:
                raise Hold("source_changed")
            if len(encode(y)) > 4096:
                raise Hold("oversized_evidence")
            answers.append(deepcopy(y))
        self.emit("observe", source=name, revision=tag, input=point, answers=answers)
        if encode(answers[0]) != encode(answers[2]):
            raise Hold("unstable_source")
        if encode(answers[1]) != encode(control["output"]):
            raise Hold("failed_control")
        self.cache[key] = answers[0]
        return answers[0]

    def turn(self, plan):
        self.check_scope()
        error = validate(plan)
        if error:
            return dict(status=error)
        if plan["op"] == "defer":
            raise Hold("model_deferred")
        body = plan["body"] or self.current
        if not body:
            return dict(status="missing_body")
        c = self.contract
        names = tuple(c.sources) if plan["compare"] else c.required
        known = list(c.task.public) + self.facts
        public = {encode(r["input"]) for r in c.task.public}
        points = [{"s": x} for x in plan["inputs"]]
        if any(encode(p) in public or not self.allowed(p["s"]) for p in points):
            return dict(status="outside_scope_or_public")
        cost = sum((name, x) not in self.cache for x in plan["inputs"] for name in names)
        if cost > self.credits:
            return dict(status="insufficient_credits", needed=cost)
        if plan["op"] == "probe" and not cost:
            return dict(status="no_new_evidence")
        self.current = body
        inputs = [r["input"] for r in known]
        fresh = [p for p in points if p not in inputs]
        slate = self.forecasts([body, plan["alternative"]], inputs + fresh)
        records = []
        for point in points:
            answers = {name: self.collect(name, point) for name in names}
            records.append(dict(input=point, answers=answers))
            if len({encode(answers[n]) for n in c.required}) != 1:
                raise Hold("authority_conflict")
            if point in fresh:
                fact = dict(input=point, output=answers[c.required[0]])
                self.facts.append(fact)
                known.append(fact)
        self.check_scope()
        results = []
        for f in slate:
            failures = []
            for row, got in zip(known, f.cells, strict=True):
                if encode(got) != encode(observed(row["output"])):
                    failures.append(dict(**row, actual=got))
            if failures:
                check = self.bench.read(f.version, [r["input"] for r in known])
                self.cells += len(check)
                if encode(check) != encode(f.cells):
                    raise Hold("unstable_candidate")
            results.append(dict(version=f.version, failures=failures))
        status = "counterexample" if results[0]["failures"] else "consistent"
        if status == "consistent" and plan["op"] == "deliver":
            status = "ready" if len(self.facts) >= c.minimum else "missing_required_probes"
        return dict(status=status, observations=records, candidates=results)

    def run(self, decide, turns, *, cut=""):
        if type(turns) is not int or not 1 <= turns <= 8:
            raise ValueError("invalid turn budget")
        self.folder.mkdir(parents=True, exist_ok=False)
        reason, delivery, used = "turn_limit", None, 0
        with (self.folder / "steps.jsonl").open("x", encoding="utf8") as self.log:
            self.emit("start", binding=self.binding, turns=turns)
            try:
                for i in range(turns):
                    self.check_scope()
                    q = request(self.contract, turns-i, self.credits,
                                self.current, self.facts, self.history)
                    used += 1
                    self.emit("request", index=i, digest=digest(q))
                    reply = decide(q)
                    if not isinstance(reply, dict):
                        raise Hold("invalid_reply")
                    plan = reply.get("plan")
                    self.emit("reply", reply=reply)
                    if reply.get("error"):
                        raise Hold(reply["error"])
                    if plan is None:
                        raise Hold("missing_proposal")
                    result = self.turn(plan)
                    self.emit("receipt", **result)
                    if result["status"] == "ready":
                        self.check_scope()
                        v = result["candidates"][0]["version"]
                        delivery = self.bench.deliver(self.folder, v, self.facts, cut)
                        self.check_scope()
                        reason = "observed_pass" if delivery["submitted"] else "failed_delivery"
                        break
                    self.history.append(dict(plan=plan, receipt=result))
            except Hold as exc:
                reason = str(exc)
            result = dict(binding=self.binding, reason=reason, turns=used, evidence=self.facts,
                          spent=self.contract.budget-self.credits, lookups=self.lookups,
                          local_cells=self.cells, delivery=delivery,
                          submitted=bool(delivery and delivery["submitted"] and reason == "observed_pass"))
            self.emit("finish", result=result)
            save(self.folder / "result.json", result)
            return result
