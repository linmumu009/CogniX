"""Trusted finite model. Only visible labels, never a true case, enter a decision."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

Names = frozenset[str]


def _object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key: {key!r}")
        result[key] = value
    return result


def parse_json(text: str) -> Any:
    return json.loads(text, object_pairs_hook=_object)


def fields(raw: Any, where: str, required: str, optional: str = "") -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise ValueError(f"{where}: expected an object")
    missing = set(required.split()) - raw.keys()
    extra = raw.keys() - set((required + " " + optional).split())
    if missing or extra:
        raise ValueError(f"{where}: missing {sorted(missing)}, unknown {sorted(extra)}")
    return raw


def name(item: Any, where: str) -> str:
    if not isinstance(item, str) or not item or not item.isprintable() or item.strip() != item:
        raise ValueError(f"{where}: expected a nonempty printable name")
    return item


def integer(value: Any, where: str, minimum: int = 0) -> int:
    if type(value) is not int or value < minimum:
        raise ValueError(f"{where}: expected an integer >= {minimum}")
    return value


def _array(items: Any, where: str, *, allow_empty: bool = True) -> list[Any]:
    if not isinstance(items, list) or (not items and not allow_empty):
        raise ValueError(f"{where}: expected {'an' if allow_empty else 'a nonempty'} array")
    return items


def names(items: Any, where: str, *, allow_empty: bool = True) -> Names:
    values = _array(items, where, allow_empty=allow_empty)
    result = frozenset(name(v, where) for v in values)
    if len(result) != len(items):
        raise ValueError(f"{where}: duplicate name")
    return result


def _cases(items: Any, universe: Names, where: str) -> Names:
    subset = names(items, where, allow_empty=False)
    if not subset <= universe:
        raise ValueError(f"{where}: unknown cases {sorted(subset - universe)}")
    return subset


@dataclass(frozen=True, slots=True)
class State:
    """Information shared by every possible history with these observations."""

    cases: Names
    facts: Names

    def __post_init__(self) -> None:
        if not self.cases:
            raise ValueError("inconsistent evidence: no possible case remains")

    def describe(self) -> dict[str, list[str]]:
        return {"cases": sorted(self.cases), "facts": sorted(self.facts)}


@dataclass(frozen=True, slots=True)
class Goal:
    id: str
    evidence: tuple[Names, ...]
    against: tuple[Names, ...]
    # Distinct answer classes, each covering one or more hidden cases.
    answers: tuple[tuple[str, Names], ...]

    def answer(self, state: State) -> str | None:
        return next((value for value, group in self.answers if state.cases <= group), None)

    def supported(self, state: State) -> bool:
        return (not self.answers or self.answer(state) is not None) and (
            not self.evidence or any(proof <= state.facts for proof in self.evidence)
        )

    def met(self, state: State) -> bool:
        return self.supported(state) and not any(proof <= state.facts for proof in self.against)

    def audit(self, state: State) -> dict[str, Any]:
        positive = self.supported(state)
        contrary = [sorted(p) for p in self.against if p <= state.facts]
        if contrary:
            judgment = "disputed" if positive else "refuted"
        else:
            judgment = "supported" if positive else "unknown"
        result: dict[str, Any] = {
            "met": positive and not contrary,
            "judgment": judgment,
            "counterevidence": contrary,
        }
        if self.answers:
            result["answer"] = self.answer(state)
        if self.evidence:
            result["supports"] = [sorted(p) for p in self.evidence if p <= state.facts]
            if not result["supports"]:
                result["missing_any_of"] = [sorted(p - state.facts) for p in self.evidence]
        return result

    @classmethod
    def read(cls, raw: Any, universe: Names) -> Goal:
        obj = fields(raw, "goal", "id", "identify answers evidence against")
        key = name(obj["id"], "goal.id")
        groups: dict[str, set[str]] = {}
        if "identify" in obj:
            if obj["identify"] is not True or "answers" in obj:
                raise ValueError(f"{key}: use identify=true or answers")
            groups = {c: {c} for c in sorted(universe)}
        elif "answers" in obj:
            mapping = obj["answers"]
            if not isinstance(mapping, dict) or mapping.keys() != universe:
                raise ValueError(f"{key}.answers: need one answer per case")
            for case, answer in mapping.items():
                groups.setdefault(name(answer, key), set()).add(case)

        def alternatives(field: str) -> tuple[Names, ...]:
            if field not in obj:
                return ()
            return tuple(
                names(proof, key, allow_empty=False)
                for proof in _array(obj[field], key, allow_empty=False)
            )

        proofs = alternatives("evidence")
        if not proofs and not groups:
            raise ValueError(f"{key}: goal without an acceptance condition")
        answers = tuple((v, frozenset(cs)) for v, cs in groups.items())
        return cls(key, proofs, alternatives("against"), answers)


@dataclass(frozen=True, slots=True)
class Outcome:
    label: str
    cases: Names
    add: Names
    remove: Names

    def apply(self, state: State) -> State:
        return State(state.cases & self.cases, (state.facts - self.remove) | self.add)

    @classmethod
    def read(cls, raw: Any, universe: Names, action: str) -> Outcome:
        obj = fields(raw, f"{action}.outcome", "label", "cases add remove")
        label = name(obj["label"], f"{action}.label")
        subset = _cases(obj["cases"], universe, label) if "cases" in obj else universe
        add = names(obj.get("add", []), f"{label}.add")
        remove = names(obj.get("remove", []), f"{label}.remove")
        if add & remove:
            raise ValueError(f"{action}/{label}: cannot add and remove the same fact")
        return cls(label, subset, add, remove)


@dataclass(frozen=True, slots=True)
class Action:
    id: str
    kind: str
    cost: int
    permissions: Names
    sources: Names
    requires: Names
    needs_if: tuple[tuple[str, Names], ...]
    unless: Names
    outcomes: tuple[Outcome, ...]
    wait: int | None

    def blocked(self, state: State, permissions: Names, trusted: Names) -> dict[str, list[str]]:
        """An action must be legal in *all* remaining cases before seeing its label."""
        missing = (self.requires - state.facts) | {
            fact for fact, group in self.needs_if if group & state.cases and fact not in state.facts
        }
        reasons = {
            "permissions": self.permissions - permissions,
            "unverified": self.sources - trusted,
            "missing": missing,
            "present": self.unless & state.facts,
        }
        return {k: sorted(v) for k, v in reasons.items() if v}

    def next_states(self, state: State) -> dict[str, State]:
        return {o.label: o.apply(state) for o in self.outcomes if o.cases & state.cases}

    @classmethod
    def read(cls, raw: Any, universe: Names) -> Action:
        obj = fields(
            raw,
            "action",
            "id kind cost permissions sources outcomes",
            "requires needs_if unless wait",
        )
        key = name(obj["id"], "action.id")
        if obj["kind"] not in ("observe", "change"):
            raise ValueError(f"{key}: kind must be observe or change")
        rules = obj.get("needs_if", {})
        if not isinstance(rules, dict):
            raise ValueError(f"{key}.needs_if: expected a fact-to-cases object")
        outcomes = tuple(
            Outcome.read(v, universe, key) for v in _array(obj["outcomes"], key, allow_empty=False)
        )
        names([o.label for o in outcomes], f"{key}.labels")
        if obj["kind"] == "observe" and any(o.remove for o in outcomes):
            raise ValueError(f"{key}: losing a fact or a capability requires kind=change")
        if frozenset().union(*(o.cases for o in outcomes)) != universe:
            raise ValueError(f"{key}: every case needs at least one possible label")
        return cls(
            key,
            obj["kind"],
            integer(obj["cost"], f"{key}.cost", 1),
            names(obj["permissions"], f"{key}.permissions"),
            names(obj["sources"], f"{key}.sources", allow_empty=False),
            names(obj.get("requires", []), f"{key}.requires"),
            tuple((name(f, key), _cases(v, universe, key)) for f, v in rules.items()),
            names(obj.get("unless", []), f"{key}.unless"),
            outcomes,
            integer(obj["wait"], f"{key}.wait") if "wait" in obj else None,
        )


@dataclass(frozen=True, slots=True)
class Problem:
    scope: str
    budget: int
    start: State
    goals: tuple[Goal, ...]
    permissions: Names
    trusted: Names
    actions: tuple[Action, ...]

    def complete(self, state: State) -> bool:
        return all(goal.met(state) for goal in self.goals)

    @classmethod
    def read(cls, raw: Any) -> Problem:
        obj = fields(
            raw, "problem", "scope budget cases goals permissions trusted actions", "initial"
        )
        cases = names(obj["cases"], "cases", allow_empty=False)
        goals = tuple(Goal.read(g, cases) for g in _array(obj["goals"], "goals", allow_empty=False))
        actions = tuple(Action.read(a, cases) for a in _array(obj["actions"], "actions"))
        names([g.id for g in goals], "goals")
        names([a.id for a in actions], "actions")
        return cls(
            name(obj["scope"], "scope"),
            integer(obj["budget"], "budget"),
            State(cases, names(obj.get("initial", []), "initial")),
            goals,
            names(obj["permissions"], "permissions"),
            names(obj["trusted"], "trusted"),
            actions,
        )
