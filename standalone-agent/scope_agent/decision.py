"""Bounded selection of independent caller checks. No world weights authorize a veto."""

from __future__ import annotations
from dataclasses import asdict, dataclass
from functools import lru_cache
from typing import Callable

from adjudication.review import authenticate
from discovery.record import digest


@dataclass(frozen=True)
class Check:
    name: str
    rejects: int  # bit set means that possible contract rejects the separate calibration example
    units: int = 1


@dataclass(frozen=True)
class Charter:
    owner: str
    revision: str
    worlds: tuple[tuple[str, ...], ...]
    probes: tuple[Check, ...]
    complete: bool

    def __post_init__(self):
        if not self.owner or not self.revision or type(self.complete) != bool:
            raise ValueError("missing authority")
        if not 1 <= len(self.worlds) <= 32 or len(self.probes) > 12:
            raise ValueError("unbounded inquiry")
        if len({tuple(sorted(w)) for w in self.worlds}) != len(self.worlds):
            raise ValueError("duplicate interpretation")
        if any(
            not all(isinstance(f, str) and f for f in w) or len(set(w)) != len(w)
            for w in self.worlds
        ):
            raise ValueError("bad projection")
        if len({p.name for p in self.probes}) != len(self.probes):
            raise ValueError("duplicate question")
        for q in self.probes:
            if (
                not q.name
                or type(q.units) != int
                or q.units <= 0
                or type(q.rejects) != int
                or not 0 <= q.rejects <= self.all
            ):
                raise ValueError("invalid question")

    @property
    def all(self):
        return (1 << len(self.worlds)) - 1

    def violations(self, fields):
        return sum(1 << i for i, w in enumerate(self.worlds) if set(w).intersection(fields))

    def binding(self, observation):
        return digest([asdict(self), observation])


@dataclass(frozen=True)
class Option:
    resolved: int
    cost_sum: int
    worst: int
    index: int | None


def settled(possible, violations):
    if not possible:
        return "conflict"
    if not possible & violations:
        return "no_veto"
    if not possible & ~violations:
        return "veto"
    return "open"


@lru_cache(maxsize=65536)
def plan(questions: tuple[Check, ...], possible: int, violations: int, budget: int, available: int):
    """Exact finite-horizon planning. The hidden role is never an argument.

    First maximize the number of roles that will get a definite action. Then
    minimize total cost across roles, then worst cost. Ties follow declaration order.
    With a valid answer, a queried partition is constant on both child sets, so
    keeping its bit costs no extra state and cannot lead to another query.
    """
    n = possible.bit_count()
    if settled(possible, violations) != "open":
        return Option(n, 0, 0, None)
    best = Option(0, 0, 0, None)
    for i, q in enumerate(questions):
        if q.units > budget or not available & (1 << i):
            continue
        yes = possible & q.rejects
        no = possible & ~q.rejects
        if not yes or not no:
            continue
        left = plan(questions, yes, violations, budget - q.units, available)
        right = plan(questions, no, violations, budget - q.units, available)
        t = Option(
            left.resolved + right.resolved,
            n * q.units + left.cost_sum + right.cost_sum,
            q.units + max(left.worst, right.worst),
            i,
        )
        if (t.resolved, -t.cost_sum, -t.worst) > (best.resolved, -best.cost_sum, -best.worst):
            best = t
    return best


@dataclass(frozen=True)
class Reply:
    """Issued by the trusted caller harness, never by a model."""

    binding: str
    probe: str
    rejects: bool | None
    replay: bool | None
    control: bool
    negative: bool

    def result(self, binding, name):
        if self.binding != binding or self.probe != name:
            raise ValueError("misbound caller observation")
        if (
            self.control is not True
            or self.negative is not False
            or type(self.rejects) != bool
            or self.rejects is not self.replay
        ):
            return None
        return self.rejects


def clarify(
    charter: Charter,
    observed: dict[str, str],
    material: str,
    consult: Callable[[str, str], Reply],
    budget: int,
    method="decision",
):
    """Investigate whether already established differences violate every live interpretation.

    'observed' maps confirmed field names to evidence digests. Use decide() to derive
    this from a real revision. This pure transition is also used for finite simulation.
    """
    if (
        type(budget) != int
        or not 0 <= budget <= 128
        or method not in ("decision", "split", "fixed", "all")
    ):
        raise ValueError("invalid inquiry")
    scope = charter.binding([material, observed])
    questions = charter.probes
    remaining = (1 << len(questions)) - 1
    possible = charter.all
    violations = charter.violations(observed)
    events = []
    spent = 0

    def finish(status):
        return {
            "binding": scope,
            "verdict": status,
            "veto": status == "veto",
            "possible": possible,
            "violations": violations,
            "spent": spent,
            "queries": events,
        }

    if not charter.complete:
        return finish("unconfirmed_authority")
    while True:
        state = settled(possible, violations)
        if state == "conflict" or (state != "open" and method != "all"):
            return finish(state)
        affordable = [
            (i, q)
            for i, q in enumerate(questions)
            if remaining & (1 << i) and spent + q.units <= budget
        ]
        if not affordable:
            return finish("unresolved" if state == "open" else state)
        if method == "decision":
            choice = plan(questions, possible, violations, budget - spent, remaining)
            if choice.index is None:
                return finish("unresolved")
            i = choice.index
        elif method == "split":
            i = max(
                affordable,
                key=lambda a: min(
                    (possible & a[1].rejects).bit_count(), (possible & ~a[1].rejects).bit_count()
                ),
            )[0]
            if not possible & questions[i].rejects or not possible & ~questions[i].rejects:
                return finish("unresolved")
        else:
            i = affordable[0][0]
        q = questions[i]
        remaining &= ~(1 << i)
        spent += q.units
        receipt = consult(scope, q.name)
        if not isinstance(receipt, Reply):
            raise ValueError("unrecognized evidence")
        answer = receipt.result(scope, q.name)
        before = possible
        if answer is not None:
            possible &= q.rejects if answer else ~q.rejects
        events.append(
            {
                "question": q.name,
                "before": before,
                "rejects": answer,
                "after": possible,
                "units": q.units,
                "receipt": digest(asdict(receipt)),
            }
        )


def decide(m, revision, proposal, decision, charter, consult, budget, method="decision"):
    """Proof of a difference under a possible interpretation does not yet warrant action."""
    authenticate(m, revision, proposal, decision)
    if decision["policy"] in ("repeat", "vote", "public"):
        raise ValueError("ungrounded findings")
    authorized = {x.field for c in m.cells for x in c.terms if x.state == "required"}
    if any(set(w) - authorized for w in charter.worlds):
        raise ValueError("foreign caller projection")
    measured = {}
    for proof in decision["proofs"]:
        measured.setdefault(proof["field"], digest(proof))
    result = clarify(charter, measured, decision["binding"], consult, budget, method)
    if decision["gaps"] and result["verdict"] == "no_veto":
        result["verdict"] = "unresolved_facts"
    if result["veto"] and not measured:
        raise ValueError("no factual basis")
    return result
