"""A masked, deterministic runner. Only the scheduler knows where the code came from."""

from __future__ import annotations

from dataclasses import dataclass, asdict

from discovery.record import digest, encode
from engineering.bridge import safe
from engineering.workspace import revision
from responsibility.agent import materialize
from checks.engineering.ledger import check
from checks.responsibility.campaign import debit
from premise_agent.bench import Bench, MODULE
from premise_agent.propose import apply, port
from premise_agent.review import investigate, deliver
from .tasks import build, get, PORTS, PAIRS
from .pairs import controlled


@dataclass(frozen=True)
class Trial:
    key: str
    task: str
    origin: str
    first: str

    def describe(self):
        return {
            **asdict(self),
            "package": PORTS[self.task].package,
            "binding": get(self.task).binding(),
        }


def schedule():
    jobs = [(k, v) for k in PAIRS for v in ("paired-a", "paired-b")] + [(k, "live") for k in PORTS]
    return [
        Trial(f"p{i:03}", *slot, "fixed" if i % 2 else "joint")
        for i, slot in enumerate(sorted(jobs, key=lambda s: digest(["ports-v1", s])), 1)
    ]


def bench_for(key, engine=None):
    t = PORTS[key]
    return Bench(get(key), build(t.package, t.legacy), engine)


class Calls:
    """Reuse an identical prompt within one block only. Charge each consuming path."""

    def __init__(self, block, contract, request):
        self.block = block
        self.contract = contract
        self.request = request
        self.calls = []
        self.uses = {}

    def send(self, name, purpose):
        def send(q):
            check(
                safe(q) and q["input"][0]["content"].startswith("Maintenance ticket\n"),
                "unsafe question",
            )
            check(name not in self.uses, "extra request for same decision")
            for j, c in enumerate(self.calls):
                if c["purpose"] == purpose and c["debit"]["request"] == digest(q):
                    self.uses[name] = j
                    return c["reply"]
            stage = len(self.calls)
            check(stage < 6, "too many requests")
            call = self.request(self.block, stage, 0, q)
            check(
                call["debit"] == debit(self.block, stage, 0, q, self.contract),
                "unauthenticated debit",
            )
            self.uses[name] = stage
            self.calls.append({**call, "purpose": purpose})
            return call["reply"]

        return send


def run(trial, request, contract, engine=None):
    if engine:
        engine.key = trial.key
    bench = bench_for(trial.task, engine)
    job = bench.job
    c = Calls(trial.key, contract, request)
    row = {
        "trial": trial.describe(),
        "contract": contract,
        "calls": c.calls,
        "uses": c.uses,
        "initial": {},
        "review": {},
        "paths": {},
    }
    versions = {}
    if trial.origin == "live":
        code, reason = apply(job.legacy, c.send("draft", "port")(port(job)))
        row["initial"]["draft"] = reason
        if code is None:
            return row, versions
    else:
        code = controlled(trial.task, trial.origin == "paired-b")
        code = materialize({MODULE: job.legacy}, {MODULE: code})[MODULE]
    versions["start"] = code
    row["initial"].update(revision=revision({MODULE: code}), public=bench.green(code))
    if any(p["state"] != "same" for p in row["initial"]["public"]):
        check(trial.origin == "live", "control failed")
        return row, versions
    row["review"] = investigate(
        bench,
        job.legacy,
        code,
        [],
        c.send("proposal", "probe"),
        ("fixed", "local", "joint", "model"),
    )
    for policy in [trial.first] + [p for p in ("fixed", "joint") if p != trial.first]:
        result, updated = deliver(
            bench,
            code,
            row["review"][policy],
            c.send(policy + ".repair", "repair"),
            c.send(policy + ".follow", "follow"),
        )
        row["paths"][policy] = result
        if updated:
            versions[policy] = updated
    check(safe(row), "unsafe receipt")
    return row, versions


def replay(t, row, engine=None):
    unused = dict(enumerate(row["calls"]))

    def replay_request(key, stage, index, q):
        c = unused.pop(stage)
        check(key == t.key and index == 0, "bad request")
        return {k: c[k] for k in ("us", "debit", "reply")}

    rebuilt, versions = run(t, replay_request, row["contract"], engine)
    check(not unused and encode(row) == encode(rebuilt), "different receipt " + t.key)
    return versions
