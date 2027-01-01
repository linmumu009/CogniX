"""A bounded offline loop. The model port receives data and returns a proposal, never a grant."""
from __future__ import annotations

from dataclasses import dataclass
import json

from .core import (
    Budget,
    Intent,
    Observation,
    Preparation,
    Sample,
    Step,
    assess,
    entry,
    stamp,
    terms,
)
from .store import freeze


@dataclass(frozen=True)
class Frame:
    action: str
    goal: str
    files: dict
    checks: tuple
    note: str | None
    feedback: Step | None
    output_cap: int
    remaining_calls: int
    rights: frozenset[str]
    reference: str
    advice: tuple[tuple[str, str], ...]


@dataclass(frozen=True)
class Reply:
    action: str
    files: dict | None = None
    text: str = ""


@dataclass(frozen=True)
class Result:
    last: Step
    log: tuple[Step, ...]
    plan: Preparation | None
    remaining: Budget


class Unobserved(Exception):
    """No archived response exists for this exact turn."""


def run(
    copy,
    propose,
    measure,
    budget,
    *,
    prefer=False,
    prepared=None,
    pending=False,
    lookup=None,
    prepare_cap=2048,
    work_cap=6144,
):
    """No implicit external retry. Each model turn is a bounded offline fixture or an exact replay."""
    t, draft, _ = copy.read()
    log, feedback = [], None
    advice = []  # Local to this invocation. Only checks can block publication.

    def stop(step):
        return Result(step, (*log, step), prepared, budget)

    while True:
        current, _, approval = copy.read()
        if current.key != t.key:
            return stop(Step("refresh", "new_ticket"))
        choice = entry(
            t,
            budget,
            prepared=prepared,
            approval=approval,
            prefer=prefer,
            pending=pending,
            prepare_cap=prepare_cap,
            work_cap=work_cap,
        )
        if choice.action not in ("work", "prepare"):
            return stop(choice)
        cap = prepare_cap if choice.action == "prepare" else work_cap
        note = prepared.note if prepared and prepared.status == "ready" else None
        can_lookup = bool(t.reference and lookup and "lookup" in t.rights)
        frame = Frame(
            choice.action,
            t.goal,
            dict(draft),
            t.checks,
            note,
            feedback,
            cap,
            min(budget.requests, budget.output // cap),
            t.rights if can_lookup else t.rights - {"lookup", "retain"},
            t.reference if can_lookup else "",
            tuple(advice),
        )
        remaining = budget.spend(cap)
        try:
            reply = propose(frame)
        except Unobserved:
            # No request was made, even in replay. Do not borrow a response from another arm.
            return stop(Step("unobserved", choice.reason))
        except (OSError, TimeoutError):
            budget = remaining
            return stop(Step("reconcile", "missing_reply"))
        budget = remaining
        log.append(choice)
        if copy.read()[0].key != t.key:
            return stop(Step("refresh", "new_ticket"))
        if type(reply) is not Reply or not isinstance(reply.text, str):
            return stop(Step("hold", "bad_reply"))
        if reply.action == "error" and reply.text == "unresolved":
            return stop(Step("reconcile", "missing_reply"))
        if reply.action in ("ask", "defer"):
            return stop(Step(reply.action, "model_requested", (reply.text,)))
        if choice.action == "prepare":
            if reply.action == "note" and reply.files is None:
                status = (
                    "ready"
                    if t.note_limit is None or len(reply.text) <= t.note_limit
                    else "note_length"
                )
            elif reply.action == "error":
                status = (
                    reply.text if reply.text in ("format", "length", "note_length") else "error"
                )
            else:
                status = "format"
            prepared = Preparation(t.key, status, reply.text if status == "ready" else "")
            log.append(Step("prepared", status))
            continue
        if reply.action == "error":
            return stop(Step("hold", reply.text))
        if reply.action == "lookup":
            if not can_lookup or not reply.text or reply.files is not None:
                return stop(Step("hold", "unsupported_lookup"))
            try:
                sample = lookup(t, reply.text)
            except (OSError, ValueError):
                return stop(Step("diagnose", "source_unavailable"))
            if type(sample) is not Sample or sample.op != reply.text:
                return stop(Step("diagnose", "wrong_sample"))
            latest = copy.retain(sample)
            if latest is None:
                return stop(Step("refresh", "source_or_ticket_changed"))
            if "retain" not in t.rights:
                advice.append((sample.op, sample.value))
            feedback = Step("model", "observation", (sample.op, sample.value))
            log.append(feedback)
            if latest != t:
                t, prepared, prefer = latest, None, False
            if problem := terms(t):
                return stop(problem)
            if not budget.permits(work_cap):
                return stop(feedback)
            continue
        if reply.action not in ("probe", "submit"):
            return stop(Step("hold", "bad_action"))
        try:
            proposal = json.loads(freeze(reply.files))
        except (TypeError, ValueError):
            return stop(Step("hold", "invalid_files"))
        if proposal.keys() != draft.keys():
            return stop(Step("hold", "file_scope"))
        draft = proposal
        intent = Intent(t.key, stamp(draft), reply.action)
        facts = []
        verdict = assess(t, intent, facts, prepared=prepared, approval=approval)
        if verdict.action == "measure":
            log.append(verdict)
            try:
                raw = measure(t, dict(draft), verdict.details)
            except (OSError, TimeoutError):
                return stop(Step("diagnose", "runner_unavailable"))
            if (
                type(raw) not in (list, tuple)
                or not all(type(f) is Observation for f in raw)
                or {f.op for f in raw} != set(verdict.details)
            ):
                return stop(Step("diagnose", "incomplete_measurement"))
            for f in raw:
                if (f.domain, f.version, f.runner) != (t.domain, intent.version, t.runner) or (
                    f.value is not None and type(f.value) is not str
                ):
                    return stop(Step("diagnose", "invalid_measurement"))
                facts.append(f)
            if copy.read()[0].key != t.key:
                return stop(Step("refresh", "new_ticket"))
            verdict = assess(t, intent, facts, prepared=prepared, approval=approval)
        if verdict.action == "commit":
            log.append(verdict)
            return stop(copy.commit(intent, draft, facts, prepared))
        # A successful probe ends at observation unless the owner authorized further exploration.
        continue_work = verdict.reason == "counterexample" or "explore" in t.rights
        if verdict.action != "model" or not continue_work or not budget.permits(work_cap):
            return stop(verdict)
        feedback = verdict
        log.append(verdict)
