"""A forecast is a commitment made before asking. Observations can withdraw it."""
from __future__ import annotations

from copy import deepcopy
from dataclasses import asdict, dataclass
from typing import Callable
from discovery.record import digest, encode
from .choice import Offer, Planner


@dataclass(frozen=True)
class Task:
    text: str
    public: tuple[dict, ...]
    offers: tuple[Offer, ...]
    source: str

    def __post_init__(self):
        if not self.source or not self.text or not 3 <= len(self.public) <= 12:
            raise ValueError("need a versioned reference and at least three examples")
        pts = [r["input"] for r in self.public] + [o.point for o in self.offers]
        if any(set(r) != {"input", "output"} for r in self.public) or len(
            set(map(encode, pts))
        ) != len(pts):
            raise ValueError("invalid or overlapping inputs")

    def binding(self):
        return digest(asdict(self))


@dataclass(frozen=True)
class Forecast:
    version: str
    public: tuple[dict, ...]
    cells: tuple[dict, ...]


def observed(output):
    return {"value": {"result": output}}


def eligible(task, forecast):
    return encode(forecast.public) == encode([observed(r["output"]) for r in task.public])


def valid_cell(cell):
    return set(cell) == {"value"} or cell == {"error": "exception"}


def investigate(
    task: Task,
    slate: list[Forecast],
    policy: str,
    budget: int,
    lookup: Callable,
    rerun: Callable,
    emit=None,
):
    """Only lookup receives the selected challenge. No oracle table or held-out tests.

    lookup(point) -> (source revision, output); rerun(version, [inputs]) ->
    two independent cells on the exact local program including a known control.
    """
    if len(slate) > 12 or len(set(f.version for f in slate)) != len(slate):
        raise ValueError("duplicate or excessive forecasts")
    if any(len(f.cells) != len(task.offers) for f in slate):
        raise ValueError("incomplete forecast")
    binding = task.binding()
    forecasts = digest([asdict(f) for f in slate])
    live = tuple(i for i, f in enumerate(slate) if eligible(task, f))
    weights = [max(1, 4 - i) for i in range(len(slate))]
    planner = Planner(
        task.offers, [f.cells for f in slate], weights, [r["input"] for r in task.public]
    )
    left = budget
    asked = []
    rows = []
    obligations = []
    control = task.public[0]
    result = dict(
        binding=binding,
        forecasts=forecasts,
        policy=policy,
        budget=budget,
        initial=list(live),
        steps=rows,
        evidence=obligations,
        checks=0,
        lookups=0,
    )

    def record(kind, note):
        if emit is not None:
            emit(kind, deepcopy(note))

    def stop(reason, held=False):
        if task.binding() != binding or digest([asdict(f) for f in slate]) != forecasts:
            raise ValueError("decision basis changed")
        choice = None if held or not live else slate[live[0]].version
        result.update(remaining=left, reason=reason, held=held, chosen=choice, live=list(live))
        record("end", result)
        return result

    while True:
        plan = planner.select(live, asked, left, policy)
        col = plan["index"]
        if col is None:
            return stop(plan["why"])
        q = task.offers[col]
        if col in asked or q.cost > left:
            raise ValueError("duplicate or over-budget dispatch")
        predictions = [slate[i].cells[col] for i in live]
        before = dict(
            plan=plan,
            remaining=left,
            live=list(live),
            input=q.point,
            price=q.cost,
            predictions=predictions,
            task=binding,
            forecasts=forecasts,
        )
        record("predict", before)
        row = dict(before, commitment=digest(before))
        rows.append(row)
        left -= q.cost
        asked.append(col)
        receipts = []
        row["receipts"] = receipts
        for point in (q.point, control["input"], q.point):
            result["lookups"] += 1
            try:
                source, output = lookup(deepcopy(point))
            except (TimeoutError, OSError):
                return stop("unavailable_reference", True)
            receipts.append(dict(source=source, output=deepcopy(output)))
            if source != task.source:
                return stop("stale_reference", True)
        actual = receipts[0]["output"]
        if encode(receipts[1]["output"]) != encode(control["output"]):
            return stop("failed_control", True)
        if encode(actual) != encode(receipts[2]["output"]):
            return stop("unstable_reference", True)

        withdrawn = []
        row["repeat"] = []
        for i, prediction in zip(live, predictions, strict=True):
            if encode(prediction) == encode(observed(actual)):
                continue
            if not valid_cell(prediction):
                return stop("unknown_prediction", True)
            again = rerun(slate[i].version, [deepcopy(control["input"]), deepcopy(q.point)])
            result["checks"] += len(again)
            row["repeat"].append(dict(id=i, cells=again))
            if encode(again) != encode([observed(control["output"]), prediction]):
                return stop("unstable_candidate", True)
            withdrawn.append(i)
        obligations.append(dict(input=deepcopy(q.point), output=deepcopy(actual)))
        row["withdrawn"] = withdrawn
        row["retracted"] = bool(live and live[0] in withdrawn)
        live = tuple(i for i in live if i not in withdrawn)
        row["after"] = list(live)
        record("observe", row)
