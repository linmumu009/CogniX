"""Turn one reproduced disagreement into experiments on actual change hunks."""

from __future__ import annotations
from difflib import SequenceMatcher

from discovery.record import digest
from engineering.runner import Data
from engineering.workspace import revision
from inquiry.agent import Inquiry
from .lab import Lab, Change, Files, verdict


def hunks(original: Files, current: Files) -> list[Data]:
    parts = []
    for key, text in current.items():
        old = original[key].splitlines(keepends=True)
        lines = text.splitlines(keepends=True)
        for tag, a, b, i, j in SequenceMatcher(None, old, lines, autojunk=False).get_opcodes():
            if tag != "equal":
                parts.append({"name": key, "base": [a, b], "current": [i, j]})
    return parts


def mix(c: Change, parts: list[Data], bits: str) -> Files:
    """0 selects the old fragment, 1 the proposed one. Positions are pre-edit, half-open."""
    before = {k: s.splitlines(keepends=True) for k, s in c.base.items()}
    lines = {k: s.splitlines(keepends=True) for k, s in c.current.items()}
    for h, x in reversed(list(zip(parts, bits, strict=True))):
        if x == "0":
            k = h["name"]
            a, b = h["base"]
            i, j = h["current"]
            lines[k][i:j] = before[k][a:b]
        elif x != "1":
            raise ValueError("bad intervention")
    return {k: "".join(v) for k, v in lines.items()}


def diagnose(c: Change, parts: list[Data], lab: Lab, evidence: Data) -> Data:
    """A measured transition can prioritize a reversion. It cannot authorize delivery."""
    width = len(parts)
    if not 1 <= width <= 8:
        return {"status": "outside_budget"}

    def outcome(files: Files) -> Data:
        if "failing_tests" in evidence:
            name, test = next(iter(evidence["failing_tests"].items()))
            result = lab.check(files, {name: test["body"]})[name]
            return {"result": result, "value": {"pass": 0, "mismatch": 1}.get(result)}
        item = evidence["reproduced"][0]["experiment"]
        obs = lab.rows(c.replace(files), [item])[0]
        result = verdict(item["kind"], obs)
        return {
            "result": result,
            "observations": obs,
            "value": {"clear": 0, "different": 1}.get(result),
        }

    # The base may already lack a new behaviour. Require actual opposite readings
    # before interpolating. A syntax/measurement error is not a binary observation.
    a, b = outcome(c.base), outcome(c.current)
    key = digest([c.binding(), evidence])
    trace: Data = {"binding": key, "base": a, "current": b, "steps": []}
    if (a["value"], b["value"]) != (0, 1):
        return {**trace, "status": "no_contrast"}
    names = [f"h{i}" for i in range(width)]
    session = Inquiry(
        {
            "task": "review",
            "scope": key,
            "focus": [],
            "fields": names,
            "vary": names,
            "actions": ["holds", "violated"],
            "policy": {"": "holds"},
            "budget": 3,
            "records": [
                {"id": "before", "x": "0" * width, "ok": ["holds"]},
                {"id": "after", "x": "1" * width, "ok": ["violated"]},
            ],
        }
    )
    while True:
        decision = session.decide()
        if decision["status"] != "ask":
            trace["status"] = decision["status"]
            if "withdrawn" in decision:
                trace["withdrawn"] = decision["withdrawn"]
            if decision["status"] == "localized":
                pair = decision["contrast"]
                trace.update(pair=pair["pair"], priority=names.index(pair["different"][0]))
            return trace
        q = decision["question"]
        trial = mix(c, parts, q["input"])
        row = outcome(trial)
        trace["steps"].append(
            {"ticket": q["ticket"], "bits": q["input"], "revision": revision(trial), **row}
        )
        if row["value"] is None:
            return {**trace, "status": "inconclusive"}
        session.receive({"ticket": q["ticket"], "value": row["value"]})


def interventions(c: Change, lab: Lab, evidence: Data) -> tuple[Data, list[tuple[Data, Files]]]:
    parts = hunks(c.base, c.current)
    trace = diagnose(c, parts, lab, evidence)
    candidates = []
    for k, h in enumerate(parts):
        line = "1" * k + "0" + "1" * (len(parts) - 1 - k)
        value = mix(c, parts, line)
        if value == c.base:
            continue
        i, j = h["current"]
        a, b = h["base"]
        candidates.append(((k != trace.get("priority"), j - i + b - a, h["name"], i), k, value))
    trace["hunks"] = parts
    return trace, [(parts[k], v) for _, k, v in sorted(candidates)[:4]]
