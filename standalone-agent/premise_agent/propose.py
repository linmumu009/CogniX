"""Untrusted text and data suggestions. A suggestion cannot install a rule or run a test."""

from __future__ import annotations

import re

from decision_agent.model import parse_json, fields
from discovery.record import encode
from responsibility.agent import materialize
from responsibility.proposals import schema, TEXT, NUMBER, question, numbered, delta
from responsibility.lab import Change
from .bench import MODULE
from .domain import accepts, changes

IMPLEMENT = schema(source=TEXT)
ITEM = schema(premise=TEXT, line=NUMBER, control=NUMBER, input=TEXT)
PROBES = schema(probes={"type": "array", "items": ITEM, "maxItems": 6})
SCOPE = """Write a small self-contained, synchronous, deterministic JavaScript CommonJS replacement for a vendor adapter. Its API remains module.exports = function run(x) { ... }. All schema-valid JSON calls must give exactly the legacy JSON result and preserve the input. No require/import, other modules, file access, time, randomness, asynchronous code or test detection. Do not hard-code sample answers."""
DELIVER = """Return the entire run.js as plan.source with no fences. Only that file. Keep it concise. No discussion."""


def context(job):
    return (
        SCOPE
        + "\n"
        + job.request
        + "\nInput schema: "
        + encode(job.spec)
        + "\nLegacy adapter (vendor is absent at delivery):\n"
        + job.legacy
        + "\nRecorded input and output examples, zero-based:\n"
        + encode(job.calls)
    )


def port(job):
    return question(context(job) + "\n" + DELIVER, IMPLEMENT, "Return the replacement module.")


def scout(job, before, code, passed):
    change = Change(job.request, {MODULE: before}, {MODULE: code}, {})
    prompt = (
        context(job)
        + "\nThe code below already passes these cases. You are now the independent tester. "
        "Do not write or repair code. Propose up to six distinct valid new calls, most discriminating first. "
        "Find assumptions in changed lines and in examples where conditions never varied independently. "
        "For each, give a brief falsifiable premise (do not give reasoning steps), an affected 1-based changed line number of the CURRENT code, "
        "a zero-based recorded example index as control, and input as a string containing a complete JSON object. "
        "Aim for a single small change per experiment. No executable experiments or predictions. "
        "A difference has to be measured independently. Empty probes is legal.\nCurrent code:"
        + numbered(change.current)
        + "\nChanges:\n"
        + delta(change)
    )
    if passed:
        prompt += (
            "\nThese additional calls have also passed. Do not repeat any of them:\n"
            + encode(passed)
        )
    return question(prompt, PROBES, "Propose concrete JSON contrasts anchored to changed lines.")


def repair(job, code, observed):
    bad = {
        "input": observed["input"],
        "expected": observed["reference"]["value"]["output"],
        "received": observed["actual"]["value"],
    }
    prompt = (
        context(job)
        + "\nCorrect the smallest underlying defect in the current code while retaining all accepted behavior. "
        "Here is a verified counterexample, not an exhaustive specification:\n"
        + encode(bad)
        + "\nCURRENT code:"
        + numbered({MODULE: code})
        + "\n"
        + DELIVER
    )
    return question(prompt, IMPLEMENT, "Return the corrected module.")


def apply(old, reply):
    if "plan" not in reply:
        return None, reply.get("error", "no_plan")
    plan = reply["plan"]
    if not isinstance(plan, dict) or set(plan) != {"source"}:
        return None, "shape"
    s = plan["source"]
    if not isinstance(s, str) or not 8 < len(s) < 11500 or "\0" in s or "```" in s:
        return None, "source"
    s = s.replace("\r\n", "\n").replace("\r", "\n").rstrip() + "\n"
    # Quality check. Isolation is provided by the separate WebAssembly runtime.
    if re.search(
        r"\b(?:require|import|eval|Function|fetch|process|globalThis|Date|performance|WebAssembly|Reflect|Proxy|__proto__)\b|Math\.random",
        s,
    ):
        return None, "outside_scope"
    try:
        s.encode("utf8")
    except UnicodeError:
        return None, "unicode"
    if s.strip() == old.strip():
        return None, "unchanged"
    return materialize({MODULE: old}, {MODULE: s})[MODULE], "edited"


def proposals(search, reply):
    good = []
    rejected = []
    seen = set(search.skip)
    if "plan" not in reply:
        return [], [reply.get("error", "no_plan")]
    plan = reply["plan"]
    if (
        not isinstance(plan, dict)
        or set(plan) != {"probes"}
        or not isinstance(plan["probes"], list)
        or len(plan["probes"]) > 6
    ):
        return [], ["shape"]
    for item in plan["probes"]:
        try:
            fields(item, "proposal", "premise line control input")
            premise, i, n, data = map(item.get, ("premise", "control", "line", "input"))
            if (
                type(i) != int
                or not 0 <= i < len(search.job.calls)
                or type(n) != int
                or n not in search.lines
                or not isinstance(premise, str)
                or not 4 <= len(premise.strip()) <= 420
            ):
                rejected.append("anchor")
                continue
            if not isinstance(data, str) or len(data) > 1600:
                raise ValueError("data")
            z = parse_json(data)
            if not accepts(search.job.spec, z):
                rejected.append("outside")
                continue
            sig = encode(z)
            if sig in seen:
                rejected.append("duplicate")
                continue
            edits = changes(search.job.points()[i], z)
            if not 1 <= len(edits) <= 6:
                rejected.append("size")
                continue
            seen.add(sig)
            p = search.describe(i, edits[0], z, "model")
            good.append({**p, "claim": premise, "anchor": n})
        except (ValueError, TypeError, OverflowError, RecursionError, UnicodeError):
            rejected.append("data")
    return good, rejected
