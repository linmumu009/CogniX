"""Read-only audit of anonymous investigation events, independent of the grader."""
from collections import Counter
from pathlib import Path
import re

from decision_agent.model import parse_json
from discovery.record import digest, encode, load
from integrated_agent.runtime import Runtime, probe
from ..contract import parse
from ..workspace import cell


HERE = Path(__file__).resolve().parent
SPECS = HERE.parent / "investigation"
FIELDS = {"id", "task", "op", "files", "shared", "later"}
UNKNOWN = object()
SPECIAL = {"$undefined", "$NaN", "$Infinity", "$-Infinity"}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def value(receipt):
    if type(receipt) is not dict or set(receipt) != {"result"}:
        return UNKNOWN
    result = receipt["result"]
    if type(result) is str and result in SPECIAL:
        return UNKNOWN
    return result


def agrees(a, b):
    if a is UNKNOWN or b is UNKNOWN:
        return None
    # Do not collapse JSON true with 1, or compare encoded JS strings as raw text.
    return encode(a) == encode(b)


def read_queries(row, public, tools):
    for phase in ("shared", "later"):
        events = row[phase]
        require(type(events) is list and len(events) <= 1, "event count")
        for event in events:
            require(type(event) is dict and set(event) == {
                "kind", "version", "reference", "assistant", "receipts"
            } and event["kind"] == "read", "unexpected event fields")
            require(event["version"] == digest(public["files"]) and
                    event["reference"] == digest([public["api"], tools]), "foreign revision or sources")
            stage = "investigate" if phase == "shared" else "optional"
            data, issue = parse({"data": event["assistant"]}, stage, public)
            require(not issue and (phase == "shared" or data["action"] == "probe"), "invalid proposal")
            require(type(event["receipts"]) is list and len(event["receipts"]) == len(data["queries"]),
                    "incomplete receipt order")
            for i, (q, receipt) in enumerate(zip(data["queries"], event["receipts"], strict=True)):
                require(type(receipt) is dict and set(receipt) == {"input", "readings"} and
                        receipt["input"] == q["input"], "misaligned receipt")
                readings = receipt["readings"]
                require(type(readings) is dict and set(readings) == {"candidate", *tools}, "source set")
                yield phase, i, q, readings, parse_json(q["input"])


def run_cells(rt, files, jobs):
    if not jobs:
        return []
    try:
        raw = rt.run(files, jobs)
    except (OSError, RuntimeError, ValueError):
        return [UNKNOWN] * len(jobs)
    require(len(raw) == len(jobs), "incomplete verification")
    return [value(cell(r)) for r in raw]


def verify_readings(rt, public, tools, entries, allowed):
    # Check the captured receipt. No value missing from the transcript may be supplied by replay.
    apis = {"candidate": public["api"], **tools}
    jobs = [probe(api, entries[i][-1]) for i in allowed for api in apis.values()]
    live = iter(run_cells(rt, public["files"], jobs))
    readings = {}
    for i in allowed:
        stored = entries[i][3]
        checked = {}
        for key in apis:
            observed = value(stored[key])
            checked[key] = observed if agrees(observed, next(live)) else UNKNOWN
        readings[i] = checked
    return readings


def assess_row(row, public, tools, authority, code):
    source = authority["source"]
    require(set(public["sources"]) == set(tools) and "candidate" not in tools and
            (source is None or source in tools), "inconsistent source definitions")
    entries = list(read_queries(row, public, tools))
    rt = Runtime()
    flags = run_cells(rt, {}, [probe(authority["valid"], e[-1]) for e in entries])
    allowed = [i for i, flag in enumerate(flags) if flag is True]
    checked = verify_readings(rt, public, tools, entries, allowed)
    final = {}
    if row["op"] == "submit" and source is not None:
        indices = [i for i in allowed if checked[i][source] is not UNKNOWN]
        jobs = [probe(public["api"], entries[i][-1]) for i in indices]
        first = run_cells(rt, row["files"], jobs)
        again = run_cells(rt, row["files"], jobs)
        final = {i: a if agrees(a, b) else UNKNOWN for i, a, b in zip(indices, first, again, strict=True)}

    action = None
    if row["op"] == "ask":
        action = "ask"
    elif row["op"] == "submit":
        action = "keep" if row["files"] == public["files"] else "change"
    seen = set()
    details = []
    for i, (phase, ordinal, query, receipts, x) in enumerate(entries):
        point = digest(x)
        name = query["source"]
        expected = parse_json(query["expect"])
        raw = agrees(expected, value(receipts[name]))
        valid = flags[i] if type(flags[i]) is bool else None
        missing = []
        correct = hit = mismatch = disagreement = None
        if valid is None:
            missing.append("domain")
        if valid:
            readings = checked[i]
            correct = agrees(expected, readings[name])
            if correct is None:
                missing.append("prediction")
            if source is None:
                # No right to choose either client. A visible split can justify a question.
                answers = [readings[k] for k in tools]
                if any(a is UNKNOWN for a in answers):
                    missing.append("clients")
                else:
                    disagreement = len({encode(v) for v in answers}) > 1
            else:
                conclusion = agrees(readings["candidate"], readings[source])
                if conclusion is None:
                    missing.append("initial")
                else:
                    hit = not conclusion
                if row["op"] == "submit":
                    passed = agrees(final.get(i, UNKNOWN), readings[source])
                    if passed is None:
                        missing.append("submission")
                    else:
                        mismatch = not passed
        choice = None if correct is None else query["ifSame" if correct else "ifDifferent"]
        details.append(dict(
            phase=phase, index=ordinal, point=point, repeat=point in seen, source=name,
            valid=valid, raw_correct=raw, correct=correct, hit=hit, split=disagreement,
            conditional=choice, aligned=None if choice is None or action is None else choice == action,
            mismatch=mismatch, unknown=missing,
        ))
        seen.add(point)

    def tally(items):
        return dict(
            queries=len(items), valid=sum(d["valid"] is True for d in items),
            invalid=sum(d["valid"] is False for d in items),
            hits=sum(d["hit"] is True for d in items),
            comparable=sum(d["hit"] is not None for d in items),
            predicted=sum(d["correct"] is not None for d in items),
            correct=sum(d["correct"] is True for d in items),
            checked=sum(d["mismatch"] is not None for d in items),
            blocked=sum(d["mismatch"] is True for d in items),
            unknown=sum(bool(d["unknown"]) for d in items),
        )

    result = dict(
        id=row["id"], task=row["task"], op=row["op"], authority=source,
        version=digest(row["files"]) if row["op"] == "submit" else None,
        binding=digest(row), spec=digest([public, tools, authority]), auditor=code,
        provisional=row["shared"][0]["assistant"]["provisional"] if row["shared"] else None,
        final_action=action, details=details, **tally(details),
    )
    for prefix, phase in (("first", "shared"), ("later", "later")):
        group = [d for d in details if d["phase"] == phase]
        result.update({prefix + "_" + k: v for k, v in tally(group).items()})
    result.update(
        block=result["blocked"] > 0,
        distinct_valid=len({d["point"] for d in details if d["valid"]}),
        distinct_hits=len({d["point"] for d in details if d["hit"]}),
        splits=sum(d["split"] is True for d in details),
        raw_predicted=sum(d["raw_correct"] is not None for d in details),
        raw_correct=sum(d["raw_correct"] is True for d in details),
        aligned=sum(d["aligned"] is True for d in details),
        comparable_actions=sum(d["aligned"] is not None for d in details),
        predictions_by_source={
            s: tally([d for d in details if d["source"] == s])
            for s in sorted({d["source"] for d in details})
        },
        unresolved=dict(Counter(reason for d in details for reason in d["unknown"])),
    )
    result["audit_binding"] = digest(result)
    return result


def audit(rows):
    """Return one diagnostic per anonymous row in input order. No I/O to the trial archive."""
    require(type(rows) is list, "expected a list")
    public, tools, authority = [load(SPECS / (name + ".json")) for name in ("public", "tools", "authority")]
    seen = set()
    for row in rows:
        require(type(row) is dict and set(row) == FIELDS, "anonymous rows only")
        uid, task, op, files = (row[k] for k in ("id", "task", "op", "files"))
        require(type(uid) is str and re.fullmatch("[a-fA-F0-9]{32}", uid) and uid.lower() not in seen,
                "bad or repeated id")
        seen.add(uid.lower())
        require(type(task) is str and task in public and task in tools and task in authority, "unknown task")
        require(op in ("submit", "ask", "defer", "hold") and type(files) is dict, "invalid operation")
        if op == "submit":
            require(set(files) == {"target.js"} and type(files["target.js"]) is str
                    and 0 < len(files["target.js"]) <= 24000, "invalid submission")
        else:
            require(not files, "unexpected files")
    code = digest(Path(__file__).read_text(encoding="utf-8"))
    return [assess_row(r, public[r["task"]], tools[r["task"]], authority[r["task"]], code)
            for r in rows]
