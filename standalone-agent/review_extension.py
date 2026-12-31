"""Bounded investigation after the owner adds obligations on previously unbound inputs.

A new sort can discard the one experiment that used to catch a defect. Reserve a
prefix for the old scope, then test contrasts inside the newly delegated region.
Only the current mandate supplies evidence. No inherited result becomes a veto.
"""
from __future__ import annotations
from dataclasses import dataclass, replace
from adjudication.mandate import Mandate, Point, next_points
from adjudication.review import Review, authenticate
from discovery.record import digest


@dataclass(frozen=True)
class Schedule:
    original: tuple[Point, ...]
    addition: tuple[Point, ...]
    limit: int
    expected: int


def schedule(previous: Mandate, current: Mandate, limit: int) -> Schedule:
    if type(limit) != int or not 0 <= limit <= 1023:
        raise ValueError("invalid investigation allowance")
    if (previous.axes, previous.fields, previous.scope) != (
        current.axes,
        current.fields,
        current.scope,
    ):
        raise ValueError("different measurements require a new review")
    original = set()
    extra = set()
    for old, new in zip(previous.cells, current.cells, strict=True):
        if old.point != new.point or old.arguments != new.arguments:
            raise ValueError("different domain")
        if old.required():
            if digest(old.required()) != digest(new.required()):
                raise ValueError("requirement changed; restart from the active mandate")
            original.add(old.point)
        elif new.required():
            extra.add(new.point)
    anchor = previous.cells[0].point
    if anchor not in original:
        raise ValueError("no shared control")
    prior = next_points(previous, {anchor}, {anchor}, limit)
    # Earlier observations may intentionally couple two factors. Count pairs
    # in the added region independently or they might all look covered.
    added = next_points(current, {anchor}, original, limit - len(prior))
    return Schedule(tuple(prior), tuple(added), limit, len(original | extra))


def projected(m: Mandate, points: tuple[Point, ...]) -> Mandate:
    """Bind a read-only, restricted measurement agenda to the current owner-issued contract."""
    control = m.cells[0]
    if control.point in points or len(set(points)) != len(points):
        raise ValueError("non-unique probes")
    cells = tuple(m.find(point) for point in points)
    if any(x is None or not x.required() for x in cells):
        raise ValueError("cannot add tests to an authorized agenda")
    return replace(m, cells=(control, *cells), identity=digest(["subset", m.identity, points]))


def run(previous, current, version, observe, limit=24):
    plan = schedule(previous, current, limit)
    history = []
    seen = set()
    reason = "no_witness"
    # Full sweeps are over the planned subset only. Explicitly report the unseen
    # part of the full contract, not the much smaller projected residual.
    baseline = None
    binding = digest([previous.identity, current.binding(version), limit])
    for label, points in (("retained", plan.original), ("additional", plan.addition)):
        if not points:
            continue
        scope = projected(current, points)
        report = Review(scope, version, observe, lambda: {}).run("sweep")
        authenticate(scope, version, {}, report)
        history.append({"region": label, "review": report})
        anchor = digest(report["events"][0]["observations"])
        if report["stop"] == "unavailable" or (baseline is not None and anchor != baseline):
            reason = "control_failure"
            break
        baseline = anchor
        seen.update(tuple(p) for p in report["covered"])
        if report["veto"]:
            reason = "confirmed"
            break
        if report["gaps"]:
            reason = "unresolved"
    if reason == "no_witness" and len(seen) < plan.expected:
        reason = "unresolved"
    return {
        "binding": binding,
        "verdict": reason,
        "veto": reason == "confirmed",
        "residual": plan.expected - len(seen),
        "cells": sum(x["review"]["cells"] for x in history),
        "history": history,
    }


def verify(previous, current, version, decision, limit=24):
    """Only for a trusted observation ledger. Check both the order and the final conclusion."""
    events = iter(e for h in decision["history"] for e in h["review"]["events"])

    def recall(stage, points):
        e = next(events, None)
        if not e or e["stage"] != stage or [list(p) for p in points] != e["points"]:
            raise ValueError("different observations")
        return e["observations"]

    expected = run(previous, current, version, recall, limit)
    if next(events, None) is not None or digest(expected) != digest(decision):
        raise ValueError("mismatched decision")
    return expected["verdict"]
