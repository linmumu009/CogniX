"""Serial, counterbalanced sampling. All arms start from the same green bytes."""

from __future__ import annotations
from dataclasses import asdict, dataclass
from time import perf_counter_ns
from typing import Callable

from discovery.record import digest
from engineering.bridge import safe
from engineering.runner import Data, failures
from engineering.workspace import patch, revision
from responsibility.agent import Agent, materialize
from responsibility.lab import Files, Lab
from responsibility.proposals import implementation
from .corpus import ALL, HISTORY, get
from .sources import MODULES, project
from .variants import paired

Request = Callable[[str, int, int, Data], Data]
NEW = "fresh"
EXISTING = "paired"
RETURN = "historical"


@dataclass(frozen=True)
class Trial:
    index: int
    wave: int
    name: str
    panel: str
    start: str
    early: bool

    @property
    def key(self) -> str:
        return f"g{self.index:03}"

    def describe(self) -> Data:
        return {**asdict(self), "key": self.key, "project": project(self.name)}


def schedule() -> list[Trial]:
    result = []
    for wave in (1, 2, 3):
        pairs = [
            (k, RETURN if k in HISTORY else EXISTING, s) for k in ALL for s in ("fault", "control")
        ]
        if wave < 3:
            pairs.extend((k, NEW, "sample") for k in MODULES)
        for i, (name, panel, start) in enumerate(
            sorted(pairs, key=lambda x: digest(["green-v1", wave, x]))
        ):
            result.append(Trial(len(result) + 1, wave, name, panel, start, (i + wave) % 2 == 0))
    return result


def debit(run: str, stage: int, index: int, q: Data, contract: str) -> Data:
    return {
        "contract": contract,
        "run": run,
        "stage": stage,
        "turn": index,
        "request": digest(q),
        "context": digest(q["system"]),
        "chars": len(q["system"]),
        "work": digest(q["input"]),
    }


def play(
    trial: Trial,
    ask: Request,
    contract: str,
    lab: Callable[[], Lab] = Lab,
    timing: dict | None = None,
) -> tuple[Data, dict[str, Files]]:
    """Replay rebuilds all business requests and decisions, retaining only measured durations."""
    t = get(trial.name)
    times = {}
    calls: list[Data] = []
    labels = ["initial", "public", "fixed", "discover", "reading"]
    row = {
        "trial": trial.describe(),
        "contract": contract,
        "calls": calls,
        "arms": {},
        "times": times,
    }
    versions = {}

    def measure(group: str, fn):
        start = perf_counter_ns()
        result = fn()
        times[group] = (perf_counter_ns() - start) // 1000 if timing is None else timing[group]
        if type(times[group]) is not int or times[group] < 0:
            raise ValueError("invalid elapsed time")
        return result

    def model(arm: str) -> Callable[[str, Data], Data]:
        stage = labels.index(arm)
        ids = []

        def send(purpose: str, q: Data) -> Data:
            if not safe(q) or not q["input"][0]["content"].startswith("Maintenance ticket\n"):
                raise ValueError("unexpected prompt")
            if len(ids) >= (3 if arm == "discover" else 1) or arm == "public":
                raise ValueError("attempt limit")
            call = ask(trial.key, stage, len(ids), q)
            if call["debit"] != debit(trial.key, stage, len(ids), q, contract) or not safe(call):
                raise ValueError("incorrect or unsafe model receipt")
            calls.append({"arm": arm, "purpose": purpose, **call})
            ids.append(purpose)
            return call["reply"].get("plan", {})

        return send

    def start() -> Files | None:
        if trial.panel != NEW:
            return paired(trial.name, trial.start == "fault")
        plan = model("initial")("generate", implementation(t.change(t.base)))
        try:
            changed = patch(t.base, plan.get("edits"))
        except ValueError as e:
            row["not_admitted"] = str(e)
            return None
        initial = materialize(t.base, changed)
        row["screening"] = lab().check(initial, t.public)
        row["candidate"] = revision(initial)
        versions["candidate"] = initial
        if failures(row["screening"]):
            row["not_admitted"] = "initial_failure"
            return None
        return initial

    files = measure("initial", start)
    if files is None:
        return row, versions
    versions["initial"] = files
    c = t.change(files)
    row["initial"] = revision(files)
    row["binding"] = c.binding()
    sequence = ["fixed", "discover"] if trial.early else ["discover", "fixed"]
    for arm in ("public", *sequence, "reading"):
        kwargs = {}
        if arm == "fixed":
            kwargs["fixed"] = t.fixed.copy()
        if arm == "reading":
            first = next(a for a in calls if a["purpose"] == "design")
            kwargs["reading"] = first["reply"].get("plan", {})
        r, v = measure(arm, lambda: Agent(c, arm, model(arm), lab(), **kwargs).run())
        if r["binding"] != row["binding"] or r["initial"] != row["initial"]:
            raise ValueError("unmatched starts")
        row["arms"][arm] = r
        versions[arm] = v
    return row, versions
