"""Blocked cross-over and per-switch counterfactuals. No private tests in the agent interface."""
from __future__ import annotations
from dataclasses import asdict, dataclass
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter_ns
from discovery.record import digest
from engineering.stage import CLIENTS
from integrated_agent.controller import MANUAL, POLICIES, Session
from integrated_agent.storage import Copy
from .sources import PICKS, ROOT, tree
from .tickets import steps

MAIN = ROOT / "runs/tenth"
RECORDS = MAIN / "records"
BUDGET = 1180
TOKEN_STOP = 6_100_000
LIMIT = 6
ARMS = tuple(k for k in POLICIES if k not in ("independent", "serial"))
CUTS = {
    "bea6028": (0, "before"),
    "bec0354": (0, "after"),
    "5c8f6e6": (0, "after"),
    "cdd37e4": (0, "between"),
    "a7ab13a": (0, "between"),
    "e31ee01": (0, "before"),
    "932d0c1": (1, "between"),
    "228409f": (0, "after"),
}


@dataclass(frozen=True)
class Trial:
    block: int
    wave: int
    position: int
    h: str
    opening: bool
    arm: str

    @property
    def key(self):
        return f"b{self.block:02}-{self.h}-{self.arm}"

    @property
    def policy(self):
        return POLICIES.get(self.arm, MANUAL)

    def describe(self):
        return {**asdict(self), "key": self.key, "cut": list(CUTS.get(self.h, (-1, "")))}


def schedule():
    # One cold and one common opening for all repairs. Repeat one of each in each project.
    first = {}
    repeat = {}
    for items in PICKS.values():
        seq = sorted(items, key=lambda h: digest(["start", h]))
        first.update({h: i % 2 == 0 for i, h in enumerate(seq)})
        repeat.update({seq[0]: True, seq[1]: False})
    out = []
    block = 0
    for wave, opening in enumerate((first, {h: not v for h, v in first.items()}, repeat), 1):
        seq = sorted(opening, key=lambda h: digest(["trial", wave, h]))
        for i, h in enumerate(seq):
            block += 1
            order = list(CLIENTS)
            if (wave + i // 4) % 2:
                order.reverse()
            offset = (wave + i) % 4
            order = order[offset:] + order[:offset]
            order += sorted(ARMS, key=lambda k: digest(["switch", block, k]))
            out.extend(Trial(block, wave, j, h, opening[h], k) for j, k in enumerate(order, 1))
    return out


def execute(spec, book, runtime, factory=Session):
    start = perf_counter_ns()
    raw = tree(spec.h)
    stages = []
    cut_at, cut = CUTS.get(spec.h, (-1, ""))
    with TemporaryDirectory(prefix="tenth-") as d:
        copy = Copy(Path(d), raw)
        for i, ticket in enumerate(steps(spec.h)):
            session = factory(
                copy,
                ticket,
                runtime,
                book,
                spec.key,
                LIMIT,
                policy=spec.policy,
                opening=spec.opening,
                cut=cut if i == cut_at else "",
            )
            stages.append(session.play(spec.arm))
            if copy.pending:
                break
        actual = copy.inspect()
        state = dict(
            pending=bool(copy.pending),
            io=copy.log,
            delta={p: s for p, s in actual.items() if s != raw[p]},
        )
    return dict(
        trial=spec.describe(),
        stages=stages,
        elapsed_us=(perf_counter_ns() - start) // 1000,
        **state,
    )
