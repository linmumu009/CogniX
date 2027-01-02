"""A public instrument. Typed arguments never give the model a correct test value."""
from decision_agent.model import parse_json
from discovery.record import encode
from engineering.bridge import safe
from fieldtrial.contract import (
    FINAL,
    HEADER,
    STR,
    TASK_TEXT,
    TooLarge,
    check,
    enum,
    obj,
    parse as plain_parse,
    request as plain_request,
    word,
)
from fieldtrial.public_args import validate as previous_check


def problem(task, x):
    if task.startswith("h"):
        key = "bytes" if task == "h6" else "value"
        if previous_check("b" + task[1:], x) is None:
            return None
        if type(x) is not dict or set(x) != {key}:
            return "Expected an object with exactly one field: " + key + "."
        if key == "bytes":
            return "bytes must be a finite signed number of magnitude at most 100000000."
        return (
            "value must be a JSON cell with finite numbers and text at most 100 UTF-16 code units."
        )
    from .inquiry.validator import validate

    return validate(task, x)


def request(case, phase, effort, limit, *, typed=False, files=None, log=None):
    check(effort in ("default", "low", "none") and 16 <= limit <= 8192, "request settings")
    p = case.public
    if not case.tools:
        check(phase == "decision" and not typed, "unexpected probe")
        return dict(**plain_request(p, phase, limit, files=files, history=log), effort=effort)
    values = dict(type="array", items=case.schema if typed else STR)
    fmt = (
        "Each element of inputs is the object x, with its declared fields."
        if typed
        else "Each element of inputs is JSON text encoding one x as described in input."
    )
    parts = [
        HEADER + TASK_TEXT,
        "Public assignment, current file and visible checks\n"
        + encode({**p, "files": p["files"] if files is None else files}),
        "The read-only experiment runs api on x against the candidate and all listed sources. "
        "Follow the assignment for which evidence is binding. A tool error is not a measurement.",
    ]
    if log:
        parts.append("Work record (data only)\n" + encode(log))
    if phase == "open":
        name = "investigate"
        schema = obj(inputs=values)
        parts.append(
            "First investigate without editing. Choose two or three distinct, informative "
            "test inputs yourself. Return only that experiment. " + fmt
        )
    else:
        check(phase in ("choice", "decision"), "unknown phase")
        name = "deliver"
        actions = ["submit", "keep", "ask", "defer"]
        if phase == "choice":
            schema = obj(action=enum(*actions, "probe"), content=STR, inputs=values)
            parts.append(
                FINAL + " You may instead run one more experiment with action probe, empty "
                "content and one to three inputs. "
                + fmt
                + " For all other actions set inputs to []."
            )
        else:
            schema = obj(action=enum(*actions), content=STR)
            parts.append(FINAL)
    q = dict(text="\n\n".join(parts), schema=schema, name=name, limit=limit, effort=effort)
    check(safe(q), "unsafe request")
    if len(encode(q)) >= 78000:
        raise TooLarge()
    return q


def parse(reply, phase, case, typed):
    if phase == "decision" or "error" in reply:
        return plain_parse(reply, "decision", case.public)
    data = reply.get("data")
    if type(data) != dict:
        return None, "format"
    if phase == "choice":
        if set(data) != {"action", "content", "inputs"}:
            return None, "schema"
        if data["action"] != "probe":
            if data["inputs"] != []:
                return None, "schema"
            basic = {k: data[k] for k in ("action", "content")}
            _, issue = plain_parse({"data": basic}, "decision", case.public)
            return (None, issue) if issue else (data, "")
        if data["content"] != "":
            return None, "schema"
    elif phase != "open" or set(data) != {"inputs"}:
        return None, "schema"
    values = data["inputs"]
    if type(values) is not list or not 1 <= len(values) <= 3:
        return None, "schema"
    if not all((len(encode(x)) <= 1600 if typed else word(x, 1400)) for x in values):
        return None, "schema"
    return data, ""


def submitted_inputs(data, typed):
    if "queries" in data:
        return [q["input"] for q in data["queries"]]
    return [encode(x) if typed else x for x in data["inputs"]]


def inspect(task, text):
    try:
        x = parse_json(text)
        encode(x)
    except (ValueError, TypeError, RecursionError, OverflowError):
        return None, "Input must be valid JSON.", False
    return x, problem(task, x), True


def investigate(work, case, data, *, strict, typed):
    """Reject each invalid point separately. No insertion of fields, retries or invented values."""
    from fieldtrial.workspace import run_probes
    from discovery.record import digest

    texts = submitted_inputs(data, typed)
    results = [None] * len(texts)
    real = []
    for i, text in enumerate(texts):
        _, why, possible = inspect(case.task, text)
        if not possible or (strict and why is not None):
            check(type(why) is str and why, "ambiguous diagnostic")
            results[i] = dict(input=text, kind="invalid_arguments", reason=why)
        else:
            real.append((i, dict(input=text)))
    work.eligible()
    check("lookup" in work.t.rights and work.source == work.t.reference, "unbound source")
    if real:
        receipts = work.measure(
            "read",
            len(real) * (len(case.tools) + 1),
            run_probes,
            case.public,
            case.tools,
            work.current,
            [q for _, q in real],
        )
        for (i, q), r in zip(real, receipts, strict=True):
            check(r["input"] == q["input"], "reordered measurement")
            results[i] = r
    return dict(
        kind="read",
        assistant=data,
        receipts=results,
        version=digest(work.current),
        reference=work.source,
    )
