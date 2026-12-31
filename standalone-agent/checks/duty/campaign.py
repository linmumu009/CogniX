"""Paired decisions under common experiments and a single common repair opportunity."""
from __future__ import annotations

from dataclasses import asdict, dataclass
from adjudication.proposals import review, revision_request
from adjudication.release import correction_evidence, disposition
from adjudication.review import POLICIES, Review
from checks.engineering.ledger import check
from checks.responsibility.campaign import debit
from checks.responsibility.ledger import check_call
from discovery.record import digest, encode
from engineering.bridge import safe
from engineering.runner import failures
from engineering.workspace import patch, revision
from responsibility.agent import materialize
from . import lab, source

GUIDED = ("follow", "local", "sweep")
ARMS = (*POLICIES, *[k + "_guided" for k in GUIDED])


@dataclass(frozen=True)
class Trial:
    number: int
    wave: int
    name: str
    start: str

    @property
    def key(self):
        return f"d{self.number:03}"

    def describe(self):
        return {
            **asdict(self),
            "key": self.key,
            "package": source.CASES[self.name][0],
            "panel": "fresh" if self.start == "fresh" else "paired",
        }


def schedule():
    out = []
    names = sorted(source.CASES, key=lambda k: digest(["trial-order", k]))
    for wave in range(3):
        for name in sorted(names, key=lambda k: digest(["duty", wave, k])):
            origin = ("parent", "release", "fresh")[(wave + names.index(name)) % 3]
            out.append(Trial(len(out) + 1, wave + 1, name, origin))
    return out


def run(trial, ask, contract, engine=None, timing=None):
    bench = lab.Bench(trial.name, engine, timing)
    t = bench.ticket
    m = t.mandate
    row = {
        "trial": trial.describe(),
        "contract": contract,
        "mandate": m.identity,
        "calls": [],
        "decisions": {},
        "repairs": {},
        "arms": {},
        "costs": bench.costs,
        "jobs": bench.logs,
    }
    artifacts = {}
    if engine:
        engine.key = trial.key
        engine.stage = "review"

    def call(purpose, stage, question):
        check(safe(question) and len(encode(question)) < 75000, "out of scope")
        receipt = ask(trial.key, stage, 0, question)
        check_call(receipt)
        check(
            receipt["debit"] == debit(trial.key, stage, 0, question, contract) and safe(receipt),
            "request or receipt changed",
        )
        a = {"purpose": purpose, **receipt}
        row["calls"].append(a)
        return receipt["reply"].get("plan", {})

    def candidate(before, plan, log):
        try:
            updated = patch(before, plan.get("edits"))
        except ValueError as err:
            log["rejected"] = str(err)
            return None
        new = materialize(before, updated)
        log["revision"] = revision(new)
        return new

    if trial.start == "fresh":
        base = source.files(trial.name, "parent")
        plan = call("draft", 0, revision_request(m, base, t.public, initial=True))
        row["draft"] = {}
        if plan == {"edits": []}:
            files = base
            row["draft"]["unchanged"] = True
        else:
            files = candidate(base, plan, row["draft"])
        if files is None:
            row["excluded"] = "invalid_draft"
            return row, artifacts
    else:
        files = source.files(trial.name, trial.start)
    files = materialize(files, files)
    start = revision(files)
    artifacts["start"] = files
    bench.begin("screen")
    public = bench.public(files)
    bench.end()
    row.update(start=start, screen=public)
    if failures(public):
        check(trial.start == "fresh", "paired candidate not green")
        row["excluded"] = "public_failure"
        return row, artifacts
    proposal = None
    raw = {}
    for policy in sorted(POLICIES, key=lambda s: digest([trial.key, "reviews", s])):
        bench.begin(policy)

        def propose():
            nonlocal proposal
            if proposal is None:
                proposal = call("forecast", 1, review(m, files, t.public, t.output, actor.anchor))
            return proposal

        actor = Review(m, start, bench.observer(files), propose)
        decision = actor.run(policy)
        bench.end()
        raw[policy] = decision
        # Exact observation receipts can be re-obtained without the model.
        row["decisions"][policy] = {**decision, "events": digest(decision["events"])}
        check(bench.costs[policy]["cells"] == decision["cells"], "uncharged measurements")
    proposal = proposal or {}
    requests = {}
    use = {}
    if any(d["veto"] for d in raw.values()):
        requests["unassisted"] = revision_request(m, files, t.public)
    for policy in GUIDED:
        d = raw[policy]
        if not d["veto"]:
            continue
        evidence = correction_evidence(m, start, proposal, d, t.output)
        q = revision_request(m, files, t.public, evidence=evidence)
        name = "witness-" + digest(q)[:12]
        check(requests.setdefault(name, q) == q, "conflicting evidence")
        use[policy] = name
    check(len(requests) <= 3, "repair allowance")
    for i, name in enumerate(sorted(requests, key=lambda s: digest([trial.key, s]))):
        evidence = call(name, 2 + i, requests[name])
        r = row["repairs"][name] = {}
        new = candidate(files, evidence, r)
        if new:
            artifacts[name] = new
            bench.begin("screen-" + name)
            r["screen"] = bench.public(new)
            bench.end()
    for arm in ARMS:
        policy = arm.removesuffix("_guided")
        d = raw[policy]
        paid = ["forecast"] if d["invited"] else []
        steps = ["screen", policy]
        options = {}
        if d["veto"]:
            name = use[policy] if arm != policy else "unassisted"
            paid.append(name)
            if name in artifacts:
                new = artifacts[name]
                steps.append("screen-" + name)
                options = {
                    "replacement": revision(new),
                    "public": row["repairs"][name]["screen"],
                    "observe": bench.observer(new),
                }
        bench.begin("verify-" + arm)
        final = disposition(m, start, proposal, d, **options)
        bench.end()
        steps.append("verify-" + arm)
        row["arms"][arm] = {**final, "requests": paid, "steps": steps}
    return row, artifacts
