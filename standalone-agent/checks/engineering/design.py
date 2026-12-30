"""Matched deployment, preassigned orders, and scoped work. No access to reference fixes."""

from __future__ import annotations

from dataclasses import dataclass, asdict
from pathlib import Path
from tempfile import TemporaryDirectory

from discovery.record import digest
from engineering.runner import Data
from engineering.stage import CLIENTS, Source, Stage
from engineering.workspace import Workspace, revision
from .cases import GROUPS, Ticket, tickets
from .origins import HERE, snapshot

MAIN = HERE.parents[1] / "runs" / "engineering-main"
SEAL = HERE / "seal.json"
RECEIPTS = HERE / "receipts.jsonl"
SUMMARY = HERE / "summary.json"
CALL_CAP = 510
TOKEN_STOP = 2_450_000
CUTS = {"step": "after", "notice": "before"}
FAMILY = {name: family for family, names in GROUPS.items() for name in names}
PLAIN = "plain"


@dataclass(frozen=True)
class Trial:
    block: int
    position: int
    name: str
    inline: bool
    repeat: bool
    arm: str

    @property
    def key(self) -> str:
        return f"b{self.block:02}-{self.name}-{self.arm}"

    @property
    def cut(self) -> str:
        return CUTS.get(self.name, "")

    @property
    def calls(self) -> int:
        if self.cut:
            return 6
        return 5 if self.name in ("queue", "search") else 4

    def describe(self) -> Data:
        return {
            **asdict(self),
            "key": self.key,
            "cut": self.cut,
            "calls": self.calls,
            "family": FAMILY[self.name],
        }


def schedule() -> list[Trial]:
    """Each source gets a cold and a preloaded start. Repeat one, balanced within family."""
    # One from each pair of tickets starts with a preloaded source.
    samples = [
        (name, i == int(digest(["engineering-v1", family]), 16) % 2)
        for family, pair in GROUPS.items()
        for i, name in enumerate(pair)
    ]
    # Use different orders in each wave, with each foreground client in
    # each position 3 times per wave. Rotate insertion of the extra control.
    out: list[Trial] = []
    for wave in range(3):
        seq = sorted(samples, key=lambda p: digest([wave, p[0], "order"]))
        for i, (name, initial) in enumerate(seq):
            inline = (
                initial
                if wave == 0
                else not initial
                if wave == 1
                else (GROUPS[FAMILY[name]].index(name) == list(GROUPS).index(FAMILY[name]) % 2)
            )
            block = wave * len(seq) + i + 1
            order = list(CLIENTS)
            if (i // 4 + wave) % 2:
                order.reverse()
            r = (i + wave) % 4
            order = order[r:] + order[:r]
            if wave != 2:
                order.insert((block * 3) % 5, PLAIN)
            out.extend(Trial(block, j, name, inline, wave == 2, k) for j, k in enumerate(order, 1))
    return out


def scopes(name: str) -> tuple[Ticket, ...]:
    items = tickets(name)
    if len(items) == 1:
        return items
    old, new = items
    handoff = (
        "The previous visible check passed on this copy. Previous scope for context:\n"
        + old.request
        + "\nCurrent scope (supersedes any conflict):\n"
        + new.request
    )

    # Preserve the old public and private contracts on extensions only.
    def retain(suite: dict[str, str]) -> dict[str, str]:
        if FAMILY[name] == "milestone":
            return {"prior_" + k: v for k, v in suite.items()}
        return {}

    return old, Ticket(
        handoff,
        new.quick,
        {**retain(old.exposed()), **new.public},
        {**retain(old.private), **new.private},
    )


def begin(work: Workspace, spec: Trial, index: int, task: Ticket) -> str:
    return work.start(index, task.request, task.quick, task.exposed(), spec.inline, spec.calls)


def execute(spec: Trial, source: Source) -> Data:
    """Never evaluate, reveal or use hidden results during a run."""
    stages = []
    with TemporaryDirectory(prefix="copy-") as folder:
        work = Workspace(Path(folder), snapshot(spec.name), spec.cut)
        for i, task in enumerate(scopes(spec.name)):
            prompt = begin(work, spec, i, task)
            result = Stage(work, source, spec.key, spec.calls).play(spec.arm)
            stages.append(
                {
                    "stage": i,
                    "prompt": digest(prompt),
                    "before": work.original,
                    "after": revision(work.files()),
                    "submitted": work.ready,
                    "events": work.events[work.start_at :],
                    **result,
                }
            )
            if result["error"] or not work.ready:
                break
        return {
            "trial": spec.describe(),
            "stages": stages,
            "blocked_rewrites": work.blocked_rewrites,
        }
