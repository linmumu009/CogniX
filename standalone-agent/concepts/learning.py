"""Selective readings inform a proposal. Only separate full reviews can promote it."""

from __future__ import annotations

from dataclasses import dataclass, replace

from .machines import Data, programs, projections, question, smallest
from .task import Task


@dataclass(frozen=True)
class Track:
    epoch: int = 0
    sources: tuple[tuple[str, int], ...] = ()
    possible: tuple[int, ...] = ()
    varied: bool = False
    tested: bool = False
    unexplained: tuple[str, tuple[str, ...]] | None = None
    field_witness: str | None = None
    paused: bool = False

    @property
    def candidate(self) -> int | None:
        winners = smallest(self.possible)
        if len(winners) == 1 and self.varied and len({w for _, w in self.sources}) >= 2:
            return winners[0]
        return None

    @property
    def active(self) -> int | None:
        return self.candidate if self.tested else None

    def withdraw(self) -> Track:
        # If a program failed before even one discriminating early verdict
        # under its original binding, do not automatically fund a successor.
        return Track(self.epoch + 1, paused=self.paused or (self.tested and not self.field_witness))

    def describe(self) -> Data:
        return describe(self)


def describe(track: Track) -> Data:
    info: Data = {
        "epoch": track.epoch,
        "sources": [{"scope": s, "width": w} for s, w in track.sources],
        "compatible": len(track.possible),
        "field_witness": track.field_witness,
        "research_paused": track.paused,
    }
    if track.unexplained:
        scope, items = track.unexplained
        return {
            **info,
            "state": "unexplained",
            "scope": scope,
            "conflict": list(items),
            "research": {"need": "richer_or_order_sensitive_description"},
        }
    if not track.sources:
        return {**info, "state": "empty"}
    if track.candidate is None:
        winners = smallest(track.possible)
        return {
            **info,
            "state": "ambiguous" if len(winners) > 1 else "forming",
            "research": question(winners) or {"need": "more_distinct_examples"},
        }
    return {
        **info,
        "state": "tested" if track.tested else "proposed",
        "program": programs()[track.candidate].describe(),
    }


def observation_mask(readings: dict[int, int]) -> tuple[int, int]:
    known, positive = 0, 0
    for i, v in readings.items():
        known |= 1 << i
        positive |= v << i
    return known, positive


def consistent(mask: int, measured: tuple[int, int]) -> bool:
    known, positive = measured
    return mask & known == positive


def bindings(task: Task, track: Track, readings: dict[int, int]) -> tuple[int, ...]:
    """Slot zero preserves the whole input. Only contrary evidence rules it out."""
    if track.active is None:
        return ()
    measured = observation_mask(readings)
    options = projections(task.words)[track.active]
    return tuple(j for j, v in enumerate(options) if consistent(v, measured))


def binding_state(track: Track, live: tuple[int, ...]) -> str:
    if track.active is None:
        return "none"
    if not live:
        return "withdrawn"
    if live[0] == 0:
        return "original"
    return "rebound" if len(live) == 1 else "competing"


def diagnosis(task: Task, track: Track, readings: dict[int, int]) -> Data:
    live = bindings(task, track, readings)
    status = binding_state(track, live)
    if track.active is None:
        return {"state": status}
    removed = []
    for j, mask in enumerate(projections(task.words)[track.active]):
        if j in live:
            continue
        i = next(i for i, v in readings.items() if ((mask >> i) & 1) != v)
        removed.append(
            {
                "omit": task.columns[j - 1] if j else None,
                "item": task.ids[i],
                "prediction": (mask >> i) & 1,
                "actual": readings[i],
            }
        )
    return {
        "state": status,
        "rejected": removed,
        "possible_omissions": [task.columns[j - 1] for j in live if j],
    }


def update(task: Task, track: Track, readings: dict[int, int]) -> tuple[Track, str]:
    """Called at settlement only. Revocation precedes formation of any replacement."""
    lost = False
    if track.active is not None:
        live = bindings(task, track, readings)
        if live:
            plan = projections(task.words)[track.active][0]
            if (
                not track.field_witness
                and live[0] == 0
                and task.threshold is not None
                and len(readings) < len(task.ids)
                and 0 < plan.bit_count() < len(task.ids)
            ):
                track = replace(track, field_witness=task.scope)
            return track, "retained" if live[0] == 0 else "local_revision"
        track = track.withdraw()
        lost = True
    complete = task.threshold is None
    assert not complete or len(readings) == len(task.ids)
    width = len(task.columns)
    full = projections(task.words)
    measured = observation_mask(readings)
    fits = tuple(i for i, views in enumerate(full) if consistent(views[0], measured))
    if not fits:
        # Distinguish an observed limitation of this language from a blank book.
        # A deletion-minimal witness uses only measured indices.
        conflict = dict(readings)
        for i in reversed(readings):
            value = conflict.pop(i)
            subset = observation_mask(conflict)
            if any(consistent(views[0], subset) for views in full):
                conflict[i] = value
        unsupported = Track(
            track.epoch + int(bool(track.sources)),
            unexplained=(task.scope, tuple(task.ids[i] for i in sorted(conflict))),
            paused=track.paused,
        )
        return unsupported, "withdrawn" if lost else "outside_search"
    remaining = tuple(i for i in fits if i in track.possible)
    if track.sources and not remaining:
        track = track.withdraw()
        lost = True
    varied = len(set(readings.values())) == 2
    # Promotion requires a pre-existing, unique minimum program. Demand
    # a new width, both results and at least one test of each possible weight.
    # After an early failure, a replacement must first predict both outcomes
    # on an independent width from ordinary work. This may resume a study,
    # but only a complete review can promote the program.
    supported = (
        track.candidate in remaining and width not in {w for _, w in track.sources} and varied
    )
    tested = complete and supported and {x.count("1") for x in task.words} == set(range(width + 1))
    after = Track(
        track.epoch,
        track.sources + ((task.scope, width),),
        remaining or fits,
        varied or track.varied,
        tested,
        paused=track.paused and not supported,
    )
    if lost:
        return after, "withdrawn"
    if tested:
        return after, "validated"
    if track.candidate is not None and track.candidate not in remaining:
        return after, "proposal_rejected"
    if after.candidate is not None:
        return after, "proposed"
    return after, "learning"
