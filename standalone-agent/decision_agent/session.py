"""Single-owner, in-memory decision session. Dispatch is simulated and does no I/O."""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Any

from .model import Action, Names, Outcome, Problem, State, fields, integer, name, names
from .planner import Limits, Planner


@dataclass(frozen=True, slots=True)
class Attempt:
    action: Action
    revision: int
    status: str = "reserved"
    receipt: tuple[str, str] | None = None
    outcome: Outcome | None = None
    foreign: tuple[tuple[str, str], ...] = ()


class Session:
    """All changes are trusted host inputs. Action labels cannot issue host events."""

    def __init__(self, problem: Problem, limits: Limits = Limits()) -> None:
        self.original = self.problem = problem
        self.limits = limits
        self.revision = 1
        self.proposer: str | None = None
        self._attempts: dict[str, Attempt] = {}
        self._pending: str | None = None
        self._conflict: str | None = None

    @property
    def state(self) -> State:
        state, _ = self._evidence()
        return state

    @property
    def spent(self) -> int:
        return sum(
            a.action.cost
            for a in self._attempts.values()
            if a.status not in ("reserved", "released")
        )

    @property
    def reserved(self) -> int:
        if self._pending is None:
            return 0
        pending = self._attempts[self._pending]
        return pending.action.cost if pending.status == "reserved" else 0

    @property
    def available(self) -> int:
        return self.problem.budget - self.spent - self.reserved

    def _evidence(self) -> tuple[State, dict[str, list[str]]]:
        """Rebuild current evidence from independent, scoped attestations.

        Losing the right to use a record cannot restore an erased resource. A
        physical transition with withdrawn semantics requires a new snapshot.
        """
        start = self.problem.start
        cases = start.cases
        support: dict[str, list[str]] = {fact: [] for fact in sorted(start.facts)}
        for key, attempt in self._attempts.items():
            result = attempt.outcome
            if result is None:
                continue
            for fact in result.remove:
                support.pop(fact, None)
            if attempt.action.sources <= self.problem.trusted:
                cases &= result.cases
                for fact in sorted(result.add):
                    support.setdefault(fact, []).append(key)
        return State(cases, frozenset(support)), support

    def decide(self, *, proof: bool = False, read_cost: int | None = None) -> dict[str, Any]:
        state, support = self._evidence()
        p = self.problem
        result: dict[str, Any] = {
            "scope": p.scope,
            "revision": self.revision,
            "proposer": self.proposer,
            "permissions": sorted(p.permissions),
            "trusted": sorted(p.trusted),
            "budget": {
                "limit": p.budget,
                "spent": self.spent,
                "reserved": self.reserved,
                "available": self.available,
            },
            **state.describe(),
            "supports": support,
            "goals": {g.id: g.audit(state) for g in p.goals},
            "attempts": {
                key: {
                    "action": a.action.id,
                    "revision": a.revision,
                    "status": a.status,
                    "receipt": list(a.receipt) if a.receipt else None,
                    "sources": sorted(a.action.sources),
                    "foreign": [list(item) for item in a.foreign],
                }
                for key, a in self._attempts.items()
            },
            "pending": self._pending,
            "choice": None,
            "feasible": [],
        }
        if self._conflict is not None:
            result.update(status="conflict", conflict=self._conflict)
            # Even an earlier apparently successful run must not stay certified.
            result["goals"] = {g.id: {"met": None, "judgment": "conflict"} for g in p.goals}
        elif self._pending is not None:
            attempt = self._attempts[self._pending]
            result["status"] = "reserved" if attempt.status == "reserved" else "reconcile"
            if attempt.status == "sent":
                # Do not give a present-tense assurance that a pending effect can defeat.
                after = attempt.action.next_states(state)
                for goal in p.goals:
                    if goal.met(state) and any(not goal.met(s) for s in after.values()):
                        result["goals"][goal.id] = {
                            "met": None,
                            "judgment": "pending",
                            "at_risk": self._pending,
                        }
        else:
            planner = Planner(p, self.limits)
            result.update(planner.decide(state, self.available, proof=proof))
            if read_cost is not None and result["status"] not in ("deliver", "unknown"):
                result["observation"] = planner.observation_need(state, self.available, read_cost)
        return result

    def reserve(self, key: str, action: str | None = None) -> str:
        """Reserve only the current choice. A proposal by itself is never a debit."""
        name(key, "attempt")
        if key in self._attempts:
            raise ValueError(f"attempt id already used: {key}")
        plan = self.decide()
        choice = plan["choice"]
        if choice is None or (action is not None and choice != action):
            raise ValueError(f"current decision is {plan['status']}, choice={choice!r}")
        selected = next(a for a in self.problem.actions if a.id == choice)
        self._attempts[key] = Attempt(selected, self.revision)
        self._pending = key
        return selected.id

    def _current(self, key: str, status: str) -> Attempt:
        if key != self._pending or self._attempts[key].status != status:
            raise ValueError(f"{key}: no matching {status} attempt")
        return self._attempts[key]

    def release(self, key: str) -> None:
        attempt = self._current(key, "reserved")
        self._attempts[key] = replace(attempt, status="released")
        self._pending = None

    def dispatch(self, key: str) -> None:
        """Count a hypothetical send. This never calls the named capability."""
        attempt = self._current(key, "reserved")
        p = self.problem
        if (
            self._conflict is not None
            or self.revision != attempt.revision
            or attempt.action.blocked(self.state, p.permissions, p.trusted)
            or self.available < 0
        ):
            raise ValueError("stale reservation")
        self._attempts[key] = replace(attempt, status="sent")
        # The pending id survives the charge, until authoritative settlement.

    def begin(self, key: str, action: str | None = None) -> str:
        chosen = self.reserve(key, action)
        self.dispatch(key)
        return chosen

    def no_effect(self, key: str) -> None:
        """Host has proved the sent request did not and cannot take effect."""
        prior = self._attempts.get(key)
        if prior is not None:
            if prior.status == "no_effect":
                return
            if prior.status in ("confirmed", "wrong_scope"):
                self._conflict = f"{key}: contrary no-effect report"
                return
        attempt = self._current(key, "sent")
        self._attempts[key] = replace(attempt, status="no_effect")
        self._pending = None

    def receive(self, key: str, scope: str, label: str) -> None:
        name(scope, "receipt.scope")
        name(label, "receipt.label")
        prior = self._attempts.get(key)
        receipt = (scope, label)
        if prior is None or prior.status in ("reserved", "released"):
            raise ValueError(f"{key}: cannot accept a receipt before dispatch")
        if prior.receipt == receipt or receipt in prior.foreign:
            return
        if scope != self.problem.scope and prior.action.kind == "change":
            # Foreign evidence has no authority over an in-scope effect. Remember it
            # even if a matching confirmation arrives before its duplicate.
            self._attempts[key] = replace(prior, foreign=prior.foreign + (receipt,))
            return
        if prior.status != "sent":
            self._conflict = f"{key}: incompatible final receipts"
            return

        attempt = self._current(key, "sent")
        action = attempt.action
        if scope != self.problem.scope:
            self._attempts[key] = replace(attempt, status="wrong_scope", receipt=receipt)
            self._pending = None
            return

        outcome = next((o for o in action.outcomes if o.label == label), None)
        if outcome is None or not (outcome.cases & self.state.cases):
            self._conflict = f"{key}: observation outside the current model"
            self._attempts[key] = replace(attempt, status="disputed", receipt=receipt)
            return
        self._attempts[key] = replace(attempt, status="confirmed", receipt=receipt, outcome=outcome)
        self._pending = None
        if action.kind == "change" and not action.sources <= self.problem.trusted:
            self._conflict = f"{key}: confirmed change with withdrawn semantics"

    def _release_unsent(self) -> None:
        if self._pending is not None and self._attempts[self._pending].status == "reserved":
            self.release(self._pending)

    def withdraw(self, source: str) -> None:
        """Discard unsupported readings. An affected confirmed write needs a new snapshot.

        Keep a sent write pending: a later authoritative no-effect result can still
        resolve it. Revocation alone proves neither success nor failure.
        """
        if source not in self.original.trusted:
            raise ValueError(f"unknown source {source!r}")
        if source not in self.problem.trusted:
            return
        self._release_unsent()
        self.problem = replace(self.problem, trusted=self.problem.trusted - {source})
        for attempt in self._attempts.values():
            if (
                attempt.action.kind == "change"
                and source in attempt.action.sources
                and attempt.status == "confirmed"
            ):
                self._conflict = f"untrusted change semantics: {source}"

    def revise(self, base: int, goals: Names, permissions: Names) -> None:
        """Replace the active subset, never the scope or the spending history."""
        if integer(base, "base", 1) != self.revision:
            raise ValueError("revision conflict")
        active = tuple(g for g in self.original.goals if g.id in goals)
        if len(active) != len(goals) or not permissions <= self.original.permissions:
            raise ValueError("revision exceeds the original scope")
        self._release_unsent()
        self.problem = replace(self.problem, goals=active, permissions=permissions)
        self.revision += 1

    def apply(self, event: Any) -> None:
        """Replay one trusted, explicitly typed input. No eval, implicit login or I/O."""
        if not isinstance(event, dict):
            raise ValueError("expected an event object")
        kind = name(event.get("type"), "event.type")
        if kind in ("reserve", "begin"):
            fields(event, kind, "type id action")
            key = name(event["id"], "attempt")
            action = name(event["action"], "action")
            if kind == "reserve":
                self.reserve(key, action)
            else:
                self.begin(key, action)
        elif kind in ("dispatch", "release", "no_effect"):
            fields(event, kind, "type id")
            handler = {
                "dispatch": self.dispatch,
                "release": self.release,
                "no_effect": self.no_effect,
            }
            handler[kind](name(event["id"], "attempt"))
        elif kind == "receipt":
            fields(event, kind, "type id scope label")
            self.receive(name(event["id"], "attempt"), event["scope"], event["label"])
        elif kind == "withdraw":
            fields(event, kind, "type source")
            self.withdraw(name(event["source"], "source"))
        elif kind == "revise":
            fields(event, kind, "type base goals permissions")
            self.revise(
                event["base"], names(event["goals"], kind), names(event["permissions"], kind)
            )
        elif kind == "proposer":
            fields(event, kind, "type name")
            self.proposer = name(event["name"], "proposer")
        else:
            raise ValueError(f"unknown event type: {kind}")
