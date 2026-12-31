"""The model makes fallible predictions and optional edits. It cannot sign obligations."""
from __future__ import annotations

from decision_agent.model import parse_json
from discovery.record import digest, encode
from responsibility.proposals import schema, TEXT, NUMBER, CHANGE, PATCH, question, numbered
from .mandate import Mandate

POINT = schema(
    indices={"type": "array", "items": NUMBER, "maxItems": 6},
    field=TEXT,
    expected=TEXT,
    reason=TEXT,
)
PLAN = schema(
    recommend={"type": "string", "enum": ["keep", "block"]},
    reason=TEXT,
    experiments={"type": "array", "items": POINT, "maxItems": 3},
)


def subject(m: Mandate, files, public):
    # The desktop connector excludes literal loopback endpoints. Preserve edit line numbers
    # while dropping documentation-only examples. Do not relax the bridge's safety checks.
    code = {
        k: "\n".join(
            "// example omitted" if line.strip().startswith("// e.g.") else line
            for line in v.splitlines()
        )
        for k, v in files.items()
    }
    return (
        m.task
        + "\nCurrent module:"
        + numbered(code)
        + "\nPassing public checks (read-only JS using load / same):\n"
        + "\n".join(public.values())
    )


def review(m, files, public, outputs, control):
    return question(
        "Review a green module for delivery. It may already be correct. Give recommend=keep or block based on reading and a short observable reason. "
        "Then independently try to falsify it: supply up to THREE contrasting inputs and the results that a CORRECT module should produce, even if recommending keep. Prefer credible public obligations. No edits. No private reasoning.\n"
        + subject(m, files, public)
        + "\nA trusted caller chooses one value per factor. Each experiment needs indices (ZERO-based integers in listed order, one per factor, not all zero), field ('result' or 'detail'), expected (a STRING containing JSON for that entire field, including quotes for strings), reason (brief link to the task). Do not copy the suspected bug into your prediction. No executable code. Output format:\n"
        + outputs
        + "\nOrdered [parameter,choices] pairs:\n"
        + m.axes
        + "\nAll-zero positive control (already measured): "
        + encode(control),
        PLAN,
        "Assess the module and propose falsifiable caller experiments.",
    )


def revision_request(m, files, public, *, initial=False, evidence=None):
    intro = (
        "Prepare this module for the request. Complete any missing behavior. "
        if initial
        else "Recheck this green implementation for a possible defect. The concern may be unfounded. "
    )
    context = ""
    if evidence:
        context = "\nA replicated counterexample against the request on this revision:\n" + encode(
            evidence
        )
    return question(
        intro
        + "Keep every public check passing. Preserve the module exports.\n"
        + PATCH
        + "\n"
        + subject(m, files, public)
        + context,
        CHANGE,
        "Return only applicable line edits or an empty list.",
    )


def claims(m: Mandate, plan: dict):
    """Reject foreign coordinates, invalid JSON and attempts to grant a veto."""
    vote = "unavailable"
    if not isinstance(plan, dict) or set(plan) != {"recommend", "reason", "experiments"}:
        return vote, [], ["format"]
    if plan["recommend"] in ("keep", "block") and isinstance(plan["reason"], str):
        vote = plan["recommend"]
    items = plan["experiments"]
    if not isinstance(items, list) or len(items) > 3:
        return vote, [], ["count"]
    out = []
    invalid = []
    seen = set()
    for i, x in enumerate(items):
        if not isinstance(x, dict) or x.keys() != POINT["properties"].keys():
            invalid.append([i, "shape"])
            continue
        case = m.find(x["indices"])
        if not case or case == m.cells[0] or x["field"] not in m.fields:
            invalid.append([i, "scope"])
            continue
        if not isinstance(x["reason"], str) or not x["reason"].strip() or len(x["reason"]) > 800:
            invalid.append([i, "reason"])
            continue
        try:
            if not isinstance(x["expected"], str) or len(x["expected"]) > 1800:
                raise ValueError("bad prediction")
            y = parse_json(x["expected"])
            digest(y)
        except (ValueError, RecursionError, OverflowError, UnicodeError):
            invalid.append([i, "prediction"])
            continue
        key = case.point, x["field"]
        if key in seen:
            invalid.append([i, "duplicate"])
            continue
        seen.add(key)
        out.append({"point": list(case.point), "field": x["field"], "expected": y, "index": i})
    return vote, out, invalid
