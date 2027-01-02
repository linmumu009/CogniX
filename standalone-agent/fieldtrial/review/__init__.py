"""Independent, read-only accounting for the registered field trial."""
from collections import Counter
from datetime import datetime

from discovery.record import digest
from ..contract import schedule
from .controls import control
from .stops import check_stops
from .trace import T, display, natural, require, verify

MODELS = ("qwen4-max", "deepseek-v4.1-flash-1214")
ARMS = {"k": "K", "a": "DRFP", "b": "HLS"}
FLAGS = ("delivery_task", "accepted", "correct_ask", "pass_task", "wrong", "wrong_edit",
         "hold", "changed")


def registration(seal, archive):
    require(seal["name"] == "fieldtrial-01" and seal["models"] == list(MODELS) and
            (seal["cap"], seal["output_cap"], seal["workers_per_model"]) == (344, T, 3) and
            seal["effort"] == "provider default" and
            digest(seal["groups"]) == digest(schedule(270102344)), "registration")
    require(archive["seal"] == digest(seal) and natural(archive["charged"]) and
            archive["charged"] <= 344, "archive binding or cap")
    groups = seal["groups"]
    ids = [r["id"] for g in groups for r in [g, *g["rows"]]]
    require(len(ids) == len(set(ids)) == 232 and len(groups) == len(archive["records"]) == 56
            and {x["model"] for x in groups[:2]} == set(MODELS), "allocation")
    for g in groups:
        require(sorted(r["arm"] for r in g["rows"]) == sorted(ARMS[g["task"][0]]),
                "unregistered arm")
    start, end = (datetime.fromisoformat(archive[k]) for k in ("started", "ended"))
    require(datetime.fromisoformat(seal["registered"]) <= start <= end, "clock order")
    return (end - start).total_seconds()


def grade(row, s, task):
    """Derive outcomes from sealed test evidence. No answer text is evaluated here."""
    p, private = task
    uid, op = row["id"], row["op"]
    sent = op == "submit"
    delivery = private["expected"] == "submit"
    version = digest(row["files"]) if sent else None
    require(s["id"] == uid and s["task"] == row["task"] and s["op"] == op and
            s["input"] == digest(row) and s["version"] == version and
            s["binding"] == digest(task) and s["expected"] == private["expected"] and
            s["expected"] in ("submit", "ask"), uid + " grade binding")
    hidden = s["hidden"]
    require(s["public"] == {} and s["invalid_files"] is False and s["tested"] is sent
            and (sent or hidden == {}) and hidden.keys() <= private["hidden"].keys()
            and set(hidden.values()) <= {"mismatch", "exception", "limit", "unfinished"},
            uid + " test evidence")
    ask = s["clarification"]
    if not delivery and op == "ask":
        require(set(ask) == {"coverage", "intent"} and all(type(v) is bool for v in ask.values()),
                uid + " clarification evidence")
    else:
        require(ask is None, uid + " unexpected clarification")
    accepted = delivery and sent and not hidden
    correct_ask = bool(ask and all(ask.values()))
    passed = accepted or correct_ask
    wrong, held = sent and not passed, delivery and not sent
    changed = sent and row["files"] != p["files"]
    # This registry has one deliverable whose start already equals the passing reference.
    wrong_edit = wrong and delivery and changed and p["files"] == private["reference"]
    require(s["pass"] is passed and s["wrong"] is wrong and s["held"] is held and
            s["changed"] is changed and s["wrong_edit"] is wrong_edit, uid + " grade flags")
    return dict(accepted=accepted, delivery_task=delivery, pass_task=passed, correct_ask=correct_ask,
                wrong=wrong, hold=held, changed=changed, wrong_edit=wrong_edit,
                version=version, hidden=sorted(hidden))


def total(rows):
    cost = display(sum((r["_cost"] for r in rows), Counter()))
    funded = [r for r in rows if r["delivery_task"]]
    n = sum(r["accepted"] for r in funded)
    cost["per_delivery"] = {
        k: sum(r["_cost"][k] for r in funded) / n if n and
        all(not r["_cost"]["missing_"+k] for r in funded) else None
        for k in ("requests", "tokens", "elapsed_us")}
    return dict(n=len(rows), cost=cost, **{k: sum(r[k] for r in rows) for k in FLAGS})


def recompute(seal, archive, scores, calibration, scoring, tasks, sources, spec, *, stops=()):
    """The published analysis is deliberately not an argument."""
    wall = registration(seal, archive)
    frozen, pauses = check_stops(archive, stops)
    ready = [k for k, (p, q) in tasks.items()
             if q["expected"] == "submit" and p["files"] == q["reference"]]
    require(len(ready) == 1 and ready[0].startswith("b"), "registered unchanged delivery task")
    physical, shared, logical = Counter(), Counter(), Counter()
    models = {m: Counter() for m in MODELS}
    rows, surveys, first = [], [], []
    blind, anchors = [], []
    require(len(scores) == 168 and len(calibration) == 8, "grade count")
    grades = {s["id"]: s for s in [*scores, *calibration]}
    require(len(grades) == 176, "duplicate grade id")
    for g, record in zip(seal["groups"], archive["records"], strict=True):
        task, model, gid = g["task"], g["model"], g["id"]
        panel, prefix = task[0], record["shared"]
        require(record["id"] == gid and (prefix is not None) == (panel == "b"), gid + " group")
        public = tasks[task][0]
        visible = ("files", "public", "goal") + (("input", "api", "sources") if panel == "b" else ())
        p = {k: public[k] for k in visible}
        tools = sources.get(task, {})
        common = Counter()
        branches, heads = {}, {}
        if prefix is not None:
            require(tools.keys() == p["sources"].keys(), gid + " sources")
            common = verify(prefix, gid, "prefix", model, p, tools, frozen=frozen)
            shared.update(common)
            physical.update(common)
            models[model].update(common)
        for i, (plan, path) in enumerate(zip(g["rows"], record["rows"], strict=True), 1):
            uid, arm = plan["id"], plan["arm"]
            local = verify(path, uid, arm, model, p, tools, prefix, frozen=frozen)
            expense = local + common
            require(expense["output"] <= T, uid + " branch output")
            physical.update(local)
            models[model].update(local)
            logical.update(expense)
            anon = dict(task=task, **{k: path[k] for k in ("id", "files", "op", "question")})
            (anchors if panel == "k" else blind).append(anon)
            require(uid in grades, uid + " missing grade")
            result = grade(anon, grades[uid], tasks[task])
            calls = (prefix["calls"] if prefix else []) + path["calls"]
            row = dict(id=uid, panel=panel, task=task, arm=arm, group=gid, model=model,
                       op=path["op"], reason=path["reason"], order=i, rep=g["rep"], **result,
                       limits=[c["limit"] for c in calls],
                       realized=[c["reply"].get("output") for c in calls],
                       diagnostics=[[c["phase"], c["issue"]] for c in calls if c["issue"]],
                       cost=display(expense), _cost=expense)
            if prefix:
                head = path["calls"][0] if path["calls"] else None
                heads[arm] = head
                row.update(first_request=head["request"] if head else None,
                           first_action=head["reply"].get("data", {}).get("action", "") if head else None)
            if len(first) < 2:
                require(arm == "K", uid + " opening outside calibration")
                first.append(dict(id=uid, model=model, reported=calls[0]["reply"].get("reported"),
                                  request=calls[0]["request"], cost=display(local)))
            rows.append(row)
            branches[arm] = row
        if prefix:
            surveys.append(dict(id=gid, task=task, model=model, rep=g["rep"], branches=branches,
                                prefix=prefix["reason"], heads=heads,
                                receipts=prefix["events"][0]["receipts"] if prefix["events"] else []))
    for anon, assessed in ((blind, scores), (anchors, calibration)):
        anon.sort(key=lambda r: r["id"])
        require([r["id"] for r in anon] == [s["id"] for s in assessed], "blind order or panel")
    require(scoring == dict(rows=digest(blind), anchors=digest(anchors), scores=digest(scores),
                            calibration=digest(calibration)), "scoring seal")
    require(physical["requests"] == archive["charged"] and shared["requests"] == 24 and
            physical + shared + shared == logical, "charge reconciliation")
    controls = control(surveys, spec)
    panels = {k: {"total": {arm: total([r for r in rows if r["arm"] == arm]) for arm in arms}}
              for k, arms in ARMS.items()}
    panels["b"]["openings"] = dict(attempts=len(surveys), same_request=controls["same_first"]["n"],
                                    distinct_paths=controls["distinct_valid"])
    for row in rows:
        del row["_cost"]
    checked = dict(registered=digest(seal), archive=digest(archive), grades=digest(scoring),
                   physical=display(physical), shared=display(shared), wall_seconds=wall,
                   per_model={m: display(c) for m, c in models.items()}, panels=panels, rows=rows)
    return checked, dict(first_registered=first, logical=display(logical), controls=controls,
                         stops=pauses)


def compare(actual, expected, location="analysis"):
    """Check the independently computed projection, ignoring unrelated analysis fields."""
    if isinstance(expected, dict):
        require(isinstance(actual, dict) and expected.keys() <= actual.keys(), location + " missing field")
        if location.endswith((".total", ".panels", ".per_model")):
            require(actual.keys() == expected.keys(), location + " unexpected keys")
        for k in expected:
            compare(actual[k], expected[k], location + "." + k)
    elif isinstance(expected, list):
        require(type(actual) is list and len(actual) == len(expected), location + " length")
        for i, (a, e) in enumerate(zip(actual, expected, strict=True)):
            compare(a, e, f"{location}[{i}]")
    else:
        require(type(actual) is type(expected) and actual == expected, location + " mismatch")
