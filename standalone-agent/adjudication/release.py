"""One revision may earn a veto. Only a separately verified replacement may lift it."""
from __future__ import annotations

from decision_agent.model import parse_json
from discovery.record import digest
from engineering.runner import failures
from .proposals import claims
from .review import actual, authenticate, mismatches


def correction_evidence(m, original, proposal, decision, outputs):
    """Material handed to a repairer. Never return an earlier vote as evidence."""
    authenticate(m, original, proposal, decision)
    if not decision["proofs"] or not decision["veto"]:
        raise ValueError("a grounded finding is required")
    proof = decision["proofs"][0]
    return {
        "output": outputs,
        "input": dict(zip([k for k, _ in parse_json(m.axes)], proof["arguments"], strict=True)),
        "field": proof["field"],
        "expected": proof["required"],
        "actual": proof["actual"],
    }


def disposition(m, original, proposal, decision, *, replacement=None, public=None, observe=None):
    """Failed, missing and contradicted repairs remain distinct in the audit trail."""
    points = authenticate(m, original, proposal, decision)
    if not decision["veto"]:
        if replacement is not None:
            raise ValueError("unsolicited edit")
        return {"outcome": "retain", "delivered": original}
    held = {"outcome": "hold", "delivered": None}
    if not replacement or replacement == original:
        return {**held, "reason": "no_replacement"}
    if not public or failures(public):
        return {**held, "reason": "original_acceptance"}
    issued = m.binding(replacement)
    audit = {"new_binding": issued}
    if points:
        # On the paid-prediction baseline the original predictions themselves are gates.
        # The other policies retain every previously observed mandatory projection.
        raw = decision["policy"] == "repeat"
        tests = claims(m, proposal)[1] if raw else []
        trace = []
        fails = []
        for stage in ("verify", "verify_again"):
            readings = observe(stage, points)
            if len(readings) != len(points):
                raise ValueError("partial verification")
            trace.append(readings)
            for p, row in zip(points, readings, strict=True):
                v = actual(m, row)
                if v is None:
                    fails.append([list(p), "unmeasured"])
                    continue
                if raw and p != m.cells[0].point:
                    wrong = [
                        x["field"]
                        for x in tests
                        if x["point"] == list(p) and digest(v[x["field"]]) != digest(x["expected"])
                    ]
                else:
                    wrong = mismatches(m.find(p), v)
                if wrong:
                    fails.append([list(p), wrong])
        audit.update(cells=2 * len(points), retest=digest([points, trace]))
        if digest(trace[0]) != digest(trace[1]):
            return {**held, **audit, "reason": "unstable_recheck"}
        if fails:
            return {**held, **audit, "reason": "failed_recheck", "example": fails[0]}
    return {"outcome": "replace", "delivered": replacement, **audit}
