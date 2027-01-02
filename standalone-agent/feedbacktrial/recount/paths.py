"""Independent checks of request positions, event ownership and reusable observations."""
import json
from .contract import CAP, OWNERS, accepts, dump, ident, natural, request, require, sha


def decoded(raw):
    def fields(entries):
        obj = dict(entries)
        require(len(obj) == len(entries), "duplicate input key")
        return obj
    try:
        obj = json.loads(raw, object_pairs_hook=fields)
        dump(obj)
        return obj
    except (TypeError, ValueError, RecursionError, OverflowError):
        return None


def canonical(x):
    if isinstance(x, list):
        return list(map(canonical, x))
    if isinstance(x, dict):
        return {k: canonical(v) for k, v in x.items()}
    return int(x) if type(x) is float and x.is_integer() else x


def same(x, y):
    return dump(canonical(x)) == dump(canonical(y))


def valid_text(s, limit):
    return type(s) is str and len(s) <= limit and not any(0xD800 <= ord(c) <= 0xDFFF for c in s)


def decision(reply, phase):
    if "error" in reply:
        return reply["error"]
    d = reply.get("data")
    if type(d) is not dict:
        return "format"
    required = set() if phase == "open" else {"action", "content"}
    if phase in ("open", "choice"):
        required.add("inputs")
    if set(d) != required:
        return "schema"
    a, text, inputs = d.get("action"), d.get("content"), d.get("inputs", [])
    if phase == "open" or phase == "choice" and a == "probe" and text == "":
        ok = type(inputs) is list and 1 <= len(inputs) <= 3 and all(valid_text(x, 1400) for x in inputs)
    else:
        ok = valid_text(text, 24000) and inputs == [] and (
            a == "submit" and text.strip() or a == "keep" and text == "" or
            a == "ask" and text.strip() and len(text) <= 1400 or a == "defer" and len(text) <= 1400)
    return "" if ok else "schema"


def debit(group, mode, c, key, fingerprint, limit):
    phase = "review" if key.startswith("review-") else key
    require((c["uid"], c["turn"], c["phase"], c["effort"], c["request"], c["limit"]) ==
            (ident(group["id"], key), 0, phase, mode, fingerprint, limit) and
            natural(c["turn"]) and natural(c["us"]) and natural(c["limit"]), "request " + key)
    r = c["reply"]
    error = r.get("error", "")
    require(all(natural(r[k]) for k in ("input", "output", "tokens", "ms", "reasoning", "cached",
                                        "items") if k in r), "negative usage")
    if error in ("timeout", "transport") or error.startswith("http-") and error not in ("http-401", "http-403"):
        require(c["issue"] == error, "missing transport issue")
        return 0, None
    require(error in ("", "length", "format", "incomplete") and r["reported"] == group["model"]
            and r["tokens"] == r["input"] + r["output"] and natural(r["items"])
            and r.get("cached", 0) <= r["input"] and r.get("reasoning", 0) <= r["output"], "meter")
    if group["panel"] != "k" and mode in ("low", "none"):
        require(r.get("echo", "none") == mode and (mode != "none" or
                r["items"] == r.get("reasoning") == 0), "effort drift")
    issue = "over_cap" if r["output"] > limit else decision(r, phase)
    require(c["issue"] == issue, "unexplained issue")
    return max(0, limit - r["output"]), None if issue else r["data"]


def endpoint(item, action, why, remaining, files=None, question=""):
    require((item["op"], item["why"], item["remaining"], item["files"], item["question"]) ==
            (action, why, remaining, files or {}, question) and natural(item["remaining"]), "endpoint")


def transaction(data, issue, event, files, p):
    if not data or data["action"] in ("defer", "ask"):
        require(event is None, "unrequested check")
        if not data:
            return "hold", issue, files, ""
        if data["action"] == "ask":
            return "ask", "clarify", files, data["content"]
        return "defer", "deferred", files, ""
    if data["action"] == "submit":
        files = {"target.js": data["content"]}
    receipts = event["receipts"]
    require(event["kind"] == "check" and event["assistant"] == data and
            set(receipts) == set(p["public"]) and event["version"] == sha(files), "check binding")
    passed = set(receipts.values()) == {"pass"}
    retry = not passed and set(receipts.values()) <= {"pass", "exception", "mismatch"}
    require(event["published"] is passed and event["fixable"] is retry, "public disposition")
    if passed:
        return "submit", "committed", files, ""
    return "hold", "public_failure" if retry else "unknown_check", files, ""


def tool_log(log, events):
    expected = []
    for e in events:
        n = len(e["receipts"]) if e["kind"] == "check" else sum(len(r.get("readings", {})) for r in e["receipts"])
        if n:
            expected.append((e["kind"], n))
    require([(t["kind"], t["cells"]) for t in log] == expected and
            all(natural(t["us"]) and natural(t["cells"]) for t in log), "tool positions")


def initial(g, rec, p):
    b = rec["base"]
    files = p["files"]
    budget = 4096 if g["panel"] == "k" else CAP
    phases = ["decision"] if g["panel"] == "k" else ["open", "choice", "decision"]
    used, events = 0, []
    for phase in phases:
        limit = 2048 if phase == "open" else budget
        h = request(p, phase, rec["mode"], limit, files, events)
        if budget < 16 or h is None:
            endpoint(b, "hold", "no_budget" if budget < 16 else "input_limit", budget)
            break
        c = rec["calls"][used]
        left, data = debit(g, rec["mode"], c, phase, h, limit)
        used += 1
        unmetered = c["issue"] in ("timeout", "transport", "over_cap") or c["issue"].startswith("http-")
        budget = 0 if unmetered else budget - limit + left
        if phase == "open" or data and data["action"] == "probe":
            if data:
                event = b["events"][len(events)]
                require(event["kind"] == "read" and event["assistant"] == data, "read role")
                events.append(event)
            if phase == "open" and not budget:
                endpoint(b, "hold", c["issue"], budget)
                break
            continue
        event = None
        if data and data["action"] in ("submit", "keep"):
            event = b["events"][len(events)]
            events.append(event)
        op, why, files, question = transaction(data, c["issue"], event, files, p)
        if phase == "choice" and why == "public_failure":
            continue
        endpoint(b, op, why, budget, files if op == "submit" else None, question)
        break
    else:
        raise ValueError("unterminated initial path")
    require(used == b["used"] and natural(b["used"]) and events == b["events"] and not b["origin"], "prefix")
    tool_log(b["tools"], events)
    return used


def views(task, rec, case):
    p, tools, schema = case
    src = OWNERS[task]
    binding = sha([task, p, src, tools])
    points = {}
    for event in rec["base"]["events"]:
        if event["kind"] != "read":
            continue
        require(event["version"] == sha(p["files"]) and event["binding"] == binding
                and event["reference"] == sha([p["api"], tools]), "read snapshot")
        for receipt, raw in zip(event["receipts"], event["assistant"]["inputs"], strict=True):
            text = receipt["input"]
            require(text == (dump(raw) if not isinstance(raw, str) else raw), "wrong point")
            x = decoded(text)
            valid = accepts(x, schema)
            readings = receipt.get("readings", {})
            if not rec["base"]["origin"]:
                require(valid == bool(readings) and (valid or receipt.get("kind") == "invalid_arguments"),
                        "input gate")
            if readings:
                require(set(readings) == set(tools) | {"candidate"}, "partial readers")
            if not valid or not src or not all("result" in readings.get(k, {}) for k in ("candidate", src)):
                continue
            key = dump(canonical(x))
            initial, target = readings["candidate"]["result"], readings[src]["result"]
            value = dict(x=x, start=initial, target=target, known=not same(initial, target))
            require(key not in points or same(points[key], value), "contradictory observation")
            points[key] = value
    if rec["base"]["op"] != "submit":
        require("measure" not in rec, "no draft to measure")
        return {}, 0
    m = rec["measure"]
    state = "unspecified" if src is None else "ready" if points else "unobserved"
    require((m["binding"], m["source"], m["version"], m["state"]) ==
            (binding, src, sha(rec["base"]["files"]), state) and natural(m["us"])
            and (points or not m["us"]), "measurement snapshot")
    visible = {k: [] for k in "SKA"}
    for expected, row in zip(points.values(), m["points"], strict=True):
        require(dump(expected) == dump({k: row[k] for k in expected}), "point order")
        if row["status"] == "unknown":
            require(row.get("reason") and "draft" not in row, "unknown measurement")
            continue
        known = expected["known"]
        mismatch = not same(row["draft"], row["target"])
        label = ("remains" if known else "new") if mismatch else ("fixed" if known else "same")
        require(row["status"] == label, "retest classification")
        item = dict(x=row["x"], source=src, observed=row["target"], draft=row["draft"])
        visible["A"].append(item)
        if known:
            visible["K"].append(item)
    return visible, sum(v["known"] for v in points.values())


def branches(g, rec, p, shown, offset):
    b = rec["base"]
    reason = "no_draft" if b["op"] != "submit" else "no_budget" if b["remaining"] < 16 else ""
    hashes = {}
    if not reason:
        hashes = {k: request(p, "review", rec["mode"], b["remaining"], b["files"], b["events"], shown[k])
                  for k in g["order"]}
        if None in hashes.values():
            reason = "input_limit"
    require(rec["ineligible"] == reason, "eligibility")
    physical, indexed = {}, {}
    for arm, v in zip(["P", *g["order"]], rec["rows"], strict=True):
        require(v["id"] == g["ids"][arm] and arm == v["arm"], "arm mapping")
        indexed[arm] = v
        if arm == "P" or reason:
            endpoint(v, b["op"], b["why"], b["remaining"], b["files"], b["question"])
            require((v["check"], v["tools"], v["call"], v["shared"], v["shown"]) ==
                    (None, [], None, "", 0), "unfunded branch")
            continue
        key = hashes[arm]
        if key not in physical:
            index = offset + len(physical)
            c = rec["calls"][index]
            left, data = debit(g, rec["mode"], c, "review-" + arm, key, b["remaining"])
            event = v["check"]
            op, why, files, question = transaction(data, c["issue"], event, b["files"], p)
            endpoint(v, op, why, left, files if op == "submit" else None, question)
            tool_log(v["tools"], [event] if event else [])
            physical[key] = (index, arm)
        index, first = physical[key]
        require(natural(v["call"]) and natural(v["shown"]) and
                (v["call"], v["shared"], v["shown"]) ==
                (index, first if arm != first else "", len(shown[arm])), "branch debit")
        require(all(dump(v[k]) == dump(indexed[first][k]) for k in
                    ("files", "op", "question", "why", "remaining", "check", "tools")), "shared result")
    require(offset + len(physical) == len(rec["calls"]), "unassigned request")
    return indexed
