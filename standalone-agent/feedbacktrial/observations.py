"""Bind readings to one explicit grant, one snapshot and one instrument."""
from time import perf_counter_ns
from actiontrial.evidence import canonical
from decision_agent.model import parse_json
from discovery.record import digest, encode
from fieldtrial.workspace import cell, run_probes
from integrated_agent.runtime import Runtime, probe
from .design import check


def interpret(task, text):
    if task.startswith("b"):
        from actiontrial.inquiry.validator import validate
    elif task.startswith("t"):
        from .text.validator import validate
    elif task.startswith("v"):
        from .values.validator import validate
    else:
        raise ValueError("no experiment on a calibration")
    try:
        x = parse_json(text)
        encode(x)
    except (ValueError, TypeError, RecursionError, OverflowError):
        return None, "Expected a JSON object."
    return x, validate(task, x)


def investigate(work, case, data):
    check(
        work.current == case.public["files"]
        and work.t.reference == work.source
        and "lookup" in work.t.rights,
        "grant unavailable",
    )
    questions = []
    order = []
    outputs = []
    for s in data["inputs"]:
        _, issue = interpret(case.task, s)
        if issue is None:
            order.append(len(outputs))
            questions.append(dict(input=s))
            outputs.append(None)
        else:
            outputs.append(dict(input=s, kind="invalid_arguments", reason=issue))
    if questions:
        results = work.measure(
            "read",
            len(questions) * (len(case.tools) + 1),
            run_probes,
            case.public,
            case.tools,
            work.current,
            questions,
        )
        for i, receipt in zip(order, results, strict=True):
            check(receipt["input"] == data["inputs"][i], "wrong argument")
            outputs[i] = receipt
    return dict(
        kind="read",
        assistant=data,
        receipts=outputs,
        version=digest(work.current),
        reference=work.source,
        binding=case.binding,
    )


def comparable(case, events):
    """Use only a model's own, valid, comparable observations. Never invent a customer."""
    source = case.source
    if source is None:
        return [], "unspecified"
    if source not in case.tools:
        return [], "revoked"
    reference = digest([case.public["api"], case.tools])
    before = digest(case.public["files"])
    points = {}
    for e in events:
        if e["kind"] != "read":
            continue
        if (e["version"], e["reference"], e.get("binding")) != (before, reference, case.binding):
            return [], "stale"
        for r in e["receipts"]:
            x, why = interpret(case.task, r["input"])
            if why is not None or r.get("kind") == "invalid_arguments":
                continue
            values = r.get("readings", {})
            if not all("result" in values.get(k, {}) for k in (source, "candidate")):
                continue
            start, target = values["candidate"]["result"], values[source]["result"]
            point = dict(
                x=x, start=start, target=target, known=canonical(start) != canonical(target)
            )
            key = canonical(x)
            if key in points and canonical(point) != canonical(points[key]):
                return [], "contradiction"
            points[key] = point
    return list(points.values()), "ready" if points else "unobserved"


def measure(case, events, files, version, *, runner=None):
    """Only replay start points. Reading the draft must not change the source program."""
    points, state = comparable(case, events)
    result = dict(
        binding=case.binding, source=case.source, version=version, state=state, points=[], us=0
    )
    if digest(files) != version:
        result["state"] = "stale"
        return result
    if not points:
        return result
    run = Runtime().run if runner is None else runner
    start = perf_counter_ns()
    values = run(files, [probe(case.public["api"], r["x"]) for r in points])
    result["us"] = (perf_counter_ns() - start) // 1000
    for point, raw in zip(points, values, strict=True):
        got = cell(raw)
        known = point["known"]
        if "result" not in got:
            row = dict(**point, status="unknown", reason=got["error"])
        else:
            fails = canonical(got["result"]) != canonical(point["target"])
            label = ("remains" if known else "new") if fails else ("fixed" if known else "same")
            row = dict(**point, status=label, draft=got["result"])
        result["points"].append(row)
    return result


def mismatches(measured):
    return [p for p in measured.get("points", []) if p["status"] in ("new", "remains")]


def visible(measured, arm):
    """Equal format including the empty view. A comparison never leaks another arm's facts."""
    check(arm in "SKA", "not a review")
    if arm == "S" or measured["state"] != "ready":
        return []
    return [
        dict(x=p["x"], source=measured["source"], observed=p["target"], draft=p["draft"])
        for p in measured["points"]
        if p["status"] != "unknown" and (arm == "A" or p["known"])
    ]


def log_for_review(events):
    # All arms receive the same raw material. Exclude local controls and non-public metadata.
    rows = []
    for e in events:
        if e["kind"] == "read":
            rows.append(dict(experiment_on_start=e["receipts"]))
        else:
            rows.append(dict(public=e["receipts"]))
    return rows
