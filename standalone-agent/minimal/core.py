"""Three decisions at a model boundary. All authority and observations come from the host."""
from __future__ import annotations

from dataclasses import asdict, dataclass
from hashlib import sha256
import json


def encode(value):
    return json.dumps(
        value, ensure_ascii=True, sort_keys=True, separators=(",", ":"), allow_nan=False
    )


def stamp(value):
    return sha256(encode(value).encode("ascii")).hexdigest()


@dataclass(frozen=True)
class Ticket:
    """A current grant, not a model-supplied message. Bump epoch on every revision."""

    domain: str  # authorization to reuse a set of measurements
    epoch: int  # includes user, permission and obligation changes
    base: str  # exact work snapshot
    goal: str
    runner: str  # target semantics, actual adapter, tool version, fixtures
    checks: tuple[tuple[str, str | None], ...]  # canonical operation+input and required output
    rights: frozenset[str]
    plan: str = "optional"  # optional, required, approval
    note_limit: int | None = None  # only when specified by the protocol
    reference: str = ""  # named, versioned, read-only source if one is authorized
    workspace: str = "fixture"  # physical copies replace this symbolic test scope at creation

    @property
    def key(self):
        return stamp({**asdict(self), "rights": sorted(self.rights)})


@dataclass(frozen=True)
class Budget:
    requests: int
    output: int  # reserved output ceilings, not measured usage or money

    def __post_init__(self):
        if any(type(x) is not int or x < 0 for x in (self.requests, self.output)):
            raise ValueError("invalid remaining budget")

    def permits(self, *ceilings):
        if any(type(x) is not int or x <= 0 for x in ceilings):
            raise ValueError("invalid request ceiling")
        return self.requests >= len(ceilings) and self.output >= sum(ceilings)

    def spend(self, ceiling):
        if type(ceiling) is not int or ceiling <= 0 or not self.permits(ceiling):
            raise ValueError("unfunded call")
        return Budget(self.requests - 1, self.output - ceiling)


@dataclass(frozen=True)
class Preparation:
    ticket: str
    status: str  # ready, length, note_length, ... Never infer consent from text.
    note: str = ""

    @property
    def key(self):
        return stamp(asdict(self))


@dataclass(frozen=True)
class Step:
    action: str
    reason: str = ""
    details: tuple = ()


def terms(ticket):
    if not all((ticket.domain, ticket.runner, ticket.base, ticket.workspace)):
        return Step("hold", "unknown_scope")
    choices = {}
    for op, want in ticket.checks:
        if want is None:
            return Step("ask", "missing_choice", (op,))
        if op in choices and choices[op] != want:
            return Step("ask", "conflict", (op, choices[op], want))
        choices[op] = want
    if not choices:
        return Step("hold", "no_acceptance")


def prerequisite(t, prepared, approval):
    if prepared and prepared.status == "unresolved":
        return Step("reconcile", "pending")
    if prepared and prepared.ticket != t.key:
        return Step("refresh", "new_ticket")
    if prepared and prepared.status not in ("ready", "length", "note_length", "format"):
        return Step("hold", "connection_or_scope")
    if (
        prepared
        and prepared.status == "ready"
        and t.note_limit is not None
        and len(prepared.note) > t.note_limit
    ):
        return Step("hold", "invalid_plan_record")
    if t.plan == "optional":
        return None
    if t.plan not in ("required", "approval"):
        return Step("hold", "unknown_requirement")
    if not prepared or prepared.status != "ready" or not prepared.note.strip():
        return Step("prepare", "plan_required")
    if t.plan == "approval" and approval != prepared.key:
        return Step("ask", "plan_approval", (prepared.key,))


def entry(
    t,
    budget,
    *,
    prepared=None,
    approval=None,
    prefer=False,
    pending=False,
    prepare_cap=2048,
    work_cap=6144,
):
    """At most one optional preparation. A known output failure is not a missing receipt."""
    if pending or (prepared and prepared.status == "unresolved"):
        return Step("reconcile", "pending")
    if "model" not in t.rights:
        return Step("hold", "no_model_permission")
    if problem := terms(t):
        return problem
    need = prerequisite(t, prepared, approval)
    if need and need.action != "prepare":
        return need
    if need or (prefer and not prepared):
        if budget.permits(prepare_cap, work_cap):
            if need and prepared:
                return Step("hold", "required_plan_failed")
            return need or Step("prepare", "discretionary")
        if need:
            return Step(
                "hold",
                "cannot_fund_both",
                (max(0, 2 - budget.requests), max(0, prepare_cap + work_cap - budget.output)),
            )
    if not budget.permits(work_cap):
        return Step(
            "hold",
            "no_work_budget",
            (max(0, 1 - budget.requests), max(0, work_cap - budget.output)),
        )
    return Step("work", "without_note" if prepared and prepared.status != "ready" else "model")


@dataclass(frozen=True)
class Intent:
    ticket: str  # bound by the host at dispatch
    version: str  # digest of the actual proposed files
    action: str  # probe or submit


@dataclass(frozen=True)
class Observation:
    domain: str
    version: str
    runner: str
    op: str
    value: str | None  # None adds no data. A known bad instrument invalidates the op.
    invalid: bool = False


@dataclass(frozen=True)
class Sample:
    """A read of the reference. It is not an observation of the candidate."""

    ticket: str
    reference: str
    op: str
    value: str


def observe(t, files, op, value, *, invalid=False):
    """For a trusted local instrument only. Never retag an external receipt using the request."""
    return Observation(t.domain, stamp(files), t.runner, op, value, invalid)


def assess(t, intent, facts, *, prepared=None, approval=None, pending=False):
    """No planning heuristic. Authorization to publish is checked again at the atomic boundary."""
    if pending or (prepared and prepared.status == "unresolved"):
        return Step("reconcile", "pending")
    if intent.ticket != t.key:
        return Step("refresh", "new_ticket")
    if intent.action not in ("probe", "submit") or not intent.version:
        return Step("hold", "invalid_action")
    if block := terms(t) or prerequisite(t, prepared, approval):
        return block
    if "verify" not in t.rights:
        return Step("hold", "no_verification_permission")
    if intent.action == "submit" and "publish" not in t.rights:
        return Step("hold", "no_publish_permission")
    current, invalid = {}, set()
    for f in facts:
        if (f.domain, f.version, f.runner) == (t.domain, intent.version, t.runner):
            readings = current.setdefault(f.op, set())
            if f.invalid:
                invalid.add(f.op)
            if f.value is not None:
                readings.add(f.value)
    missing, uncertain = [], []
    for op, want in dict(t.checks).items():
        seen = current.get(op)
        if seen is None:
            missing.append(op)
        elif op in invalid or len(seen) != 1:
            uncertain.append(op)
        elif want not in seen:
            return Step("model", "counterexample", (op, want, next(iter(seen))))
    if uncertain:
        return Step("diagnose", "unreliable_measurement", tuple(uncertain))
    if missing:
        return Step("measure", "missing", tuple(missing))
    if intent.action == "probe":
        return Step("model", "probe_passed")
    return Step("commit", "conditional", (t.key, intent.version))
