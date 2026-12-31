"""Owner-issued, finite caller contracts. No proposal can extend the release conditions."""
from __future__ import annotations
from dataclasses import dataclass
from itertools import product
from math import prod
from typing import Callable

from decision_agent.model import parse_json
from discovery.record import digest, encode

Point = tuple[int, ...]
Values = tuple[object, ...]


@dataclass(frozen=True)
class Rule:
    """Only the host assembling the review can supply a rule, its scope and its priority."""

    source: str
    role: str
    derive: Callable[[Values], dict[str, object]]


@dataclass(frozen=True)
class Term:
    field: str
    state: str
    sources: tuple[str, ...]
    target: str | None


@dataclass(frozen=True)
class Case:
    point: Point
    arguments: str
    terms: tuple[Term, ...]

    def required(self):
        return {t.field: parse_json(t.target) for t in self.terms if t.state == "required"}

    def state(self, field):
        return next((t.state for t in self.terms if t.field == field), "unowned")


def reconcile(rules: tuple[Rule, ...], values: Values, fields: tuple[str, ...]):
    claims = {f: [] for f in fields}
    for r in rules:
        if not r.source.strip() or r.role not in ("must", "advice"):
            raise ValueError("unrecognized source")
        for name, target in r.derive(values).items():
            if name not in claims or len(encode(target)) > 1600:
                raise ValueError("bad contract projection")
            claims[name].append((r.role, r.source, encode(target)))
    result = []
    for name, rows in claims.items():
        binding = [(s, y) for role, s, y in rows if role == "must"]
        answers = {a for _, a in binding}
        if len(answers) == 1:
            state = "required"
        elif answers:
            state = "conflict"
        else:
            state = "advisory" if rows else "unowned"
        result.append(
            Term(
                name,
                state,
                tuple(sorted({s for _, s, _ in rows})),
                next(iter(answers)) if state == "required" else None,
            )
        )
    return tuple(result), claims


@dataclass(frozen=True)
class Mandate:
    task: str
    axes: str
    fields: tuple[str, ...]
    cells: tuple[Case, ...]
    scope: str
    identity: str

    @classmethod
    def issue(
        cls,
        task: str,
        axes: dict,
        fields: tuple[str, ...],
        rules: tuple[Rule, ...],
        scope: str,
        epoch: str = "1",
    ):
        """Freeze expectations before reading a candidate. scope binds caller, tests and runtime."""
        if (
            not task.strip()
            or not scope
            or not epoch
            or not fields
            or len(set(fields)) != len(fields)
        ):
            raise ValueError("incomplete contract")
        if not 1 <= len(axes) <= 6 or any(
            not k or not v or len(set(map(encode, v))) != len(v) for k, v in axes.items()
        ):
            raise ValueError("invalid factor grid")
        size = prod(map(len, axes.values()))
        if not 2 <= size <= 1024:
            raise ValueError("unbounded contract")
        if len({r.source for r in rules}) != len(rules):
            raise ValueError("duplicate source")
        cases = []
        signed = []
        inputs = encode(list(axes.items()))
        for point in product(*[range(len(a)) for a in axes.values()]):
            values = tuple(v[i] for i, v in zip(point, axes.values(), strict=True))
            terms, claims = reconcile(rules, values, fields)
            signed.append([point, claims])
            cases.append(Case(point, encode(values), terms))
        identity = digest([task, inputs, fields, signed, scope, epoch])
        return cls(task, inputs, fields, tuple(cases), scope, identity)

    def binding(self, revision: str):
        return digest([self.identity, revision])

    def find(self, point):
        if not isinstance(point, (list, tuple)) or any(type(x) is not int for x in point):
            return None
        p = tuple(point)
        return next((c for c in self.cells if c.point == p), None)


def facets(point: Point):
    # A local probe retires only factor values and interactions actually observed.
    return {(i, x, j, y) for i, x in enumerate(point) for j, y in enumerate(point) if i <= j}


def next_points(m: Mandate, seen: set[Point], skip: set[Point], count: int, *, complete=False):
    """Greedy pair coverage, with content-independent tie breaks and an optional full sweep."""
    measured = set().union(*(facets(x) for x in seen))
    choices = {
        c.point: facets(c.point) for c in m.cells if c.point not in skip | seen and c.required()
    }
    rows = []
    while choices and len(rows) < count:
        p = max(choices, key=lambda x: len(choices[x] - measured))
        if not complete and choices[p] <= measured:
            break
        measured.update(choices.pop(p))
        rows.append(p)
    return rows
