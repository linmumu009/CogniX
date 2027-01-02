"""Check recorded paths without replaying the collection engine or any submission."""
from collections import Counter
import re

from discovery.record import digest
from ..contract import TooLarge, parse, request

T = 8192
FIELDS = ("input", "output", "tokens", "cached", "reasoning", "ms")
COST = ("requests", "call_us", "tool_runs", "cells", "tool_us", "elapsed_us", *FIELDS)


def require(ok, where):
    if not ok:
        raise ValueError(where)


def natural(value):
    return type(value) is int and value >= 0


def meter(call, model, cap, key, *, frozen=False):
    r = call["reply"]
    require(natural(call["us"]) and all(natural(r[k]) for k in FIELDS if k in r),
            key + " invalid meter")
    error = r.get("error", "")
    if error == "timeout":
        require(frozen and set(r) == {"error", "ms"} and 179000 <= r["ms"] < 200000
                and call["us"] >= (r["ms"] - 5) * 1000, key + " unverified timeout")
        return None
    if re.fullmatch(r"http-[1-5]\d\d", error):
        require(error not in ("http-401", "http-403") and set(r) <= {"ms", "error"},
                key + " invalid HTTP receipt")
        return None
    require(error in ("", "length", "incomplete", "format") and r.get("reported") == model,
            key + " model or status")
    require(all(k in r for k in ("input", "output", "tokens")) and
            r["tokens"] == r["input"] + r["output"] and r["output"] <= cap and
            r.get("cached", 0) <= r["input"] and r.get("reasoning", 0) <= r["output"],
            key + " usage")
    return r["output"]


def amounts(path):
    """Flat, additive ledger. Missing provider counters travel with their known subtotals."""
    out = Counter()
    for c in path["calls"]:
        out.update(requests=1, call_us=c["us"])
        for name in FIELDS:
            if name in c["reply"]:
                out[name] += c["reply"][name]
            else:
                out["missing_" + name] += 1
    for t in path["tools"]:
        out.update(tool_runs=1, cells=t["cells"], tool_us=t["us"])
    out["elapsed_us"] = out["tool_us"] + out["call_us"]
    return out


def display(ledger):
    return dict({k: ledger[k] for k in COST},
                unknown={k: ledger["missing_" + k] for k in FIELDS})


def history(arm, events):
    if not events:
        return None
    last = events[-1]
    if arm == "H":
        return [{k: e[k] for k in ("kind", "assistant", "receipts")} for e in events]
    if arm == "S":
        observations = [{**q, "observed": r["readings"]} for e in events if e["kind"] == "read"
                        for q, r in zip(e["assistant"]["queries"], e["receipts"], strict=True)]
        return dict(provisional=events[0]["assistant"].get("provisional"),
                    observations=observations,
                    public_check=last["receipts"] if last["kind"] == "check" else None)
    if last["kind"] == "check":
        return {"public_check": last["receipts"]}
    return dict(query=last["assistant"]["queries"][-1], result=last["receipts"][-1],
                provisional=last["assistant"].get("provisional"))


def check_event(e, tool, data, files, p, sources, kind, key):
    require(e["kind"] == tool["kind"] == kind and natural(tool["us"]) and natural(tool["cells"])
            and e["version"] == digest(files) and digest(e["assistant"]) == digest(data),
            key + " tool binding")
    results = e["receipts"]
    if kind == "read":
        require(files == p["files"] and e["reference"] == digest([p["api"], sources]) and
                len(results) == len(data["queries"]) and
                tool["cells"] == len(results) * (1 + len(sources)), key + " source binding")
        for q, r in zip(data["queries"], results, strict=True):
            require(r["input"] == q["input"] and set(r["readings"]) == {"candidate", *sources},
                    key + " query binding")
        return
    values = set(results.values())
    require(results.keys() == p["public"].keys() and tool["cells"] == len(results) and
            values <= {"pass", "exception", "mismatch", "unfinished", "limit"} and
            e["published"] is (values == {"pass"}) and
            e["fixable"] is (values != {"pass"} and values <= {"pass", "exception", "mismatch"}),
            key + " public gate")


def verify(path, uid, arm, model, p, sources, shared=None, *, frozen=frozenset()):
    """Derive the next allowed phase, request and end state from the registered arm."""
    require(path["id"] == uid, uid + " path id")
    calls, events, tools = path["calls"], path["events"], path["tools"]
    funds = shared["remaining"] if shared else T
    prior = shared["events"] if shared else []
    files, question, note = p["files"], "", None
    used = count = 0
    end = ("hold", "prefix_unfunded") if not funds else None
    first = {"prefix": ("investigate", 2048), "R": ("decision", 6144),
             "P": ("note", 2048), "F": ("note", 2048)}
    turns = 1 if arm in ("K", "D", "prefix") else 2
    for i in range(turns):
        if end:
            break
        key = f"{uid}/{i}"
        phase, cap = ("decision", funds)
        if i == 0:
            phase, cap = ("optional", 4096) if shared else first.get(arm, (phase, cap))
        view = note if arm in ("P", "F") else history(arm, prior + events[:used])
        try:
            q = request(p, phase, cap, files=files, history=view, arm=arm if phase == "note" else None)
        except TooLarge:
            require(arm != "prefix", key + " oversized opening")
            end = ("hold", "input_limit")
            break
        require(i < len(calls) and cap <= funds, key + " missing request or funds")
        c = calls[i]
        require(c["phase"] == phase and natural(c["limit"]) and c["limit"] == cap and
                c["request"] == digest(q), key + " phase, limit or request digest")
        spent = meter(c, model, cap, key, frozen=(uid, i) in frozen)
        funds = 0 if spent is None else funds - spent
        count += 1
        data, issue = parse(c["reply"], phase, p)
        require(c["issue"] == issue, key + " issue")
        if phase == "note":
            note = data
            if issue not in ("", "length", "format", "schema"):
                end = ("hold", issue)
            continue
        if phase == "investigate":
            end = ("prefix", issue or "observed")
        elif not data:
            end = ("hold", issue)
        elif data["action"] == "ask":
            end, question = ("ask", "clarify"), data["content"]
        elif data["action"] == "defer":
            end = ("defer", "model_deferred")
        if not data or (phase != "investigate" and end):
            continue
        require(used < len(events) and used < len(tools), key + " missing observation")
        e = events[used]
        read = phase == "investigate" or data["action"] == "probe"
        if not read and data["action"] == "submit":
            files = {"target.js": data["content"]}
        check_event(e, tools[used], data, files, p, sources, "read" if read else "check", key)
        used += 1
        if not read:
            if e["published"]:
                end = ("submit", "committed")
            elif not e["fixable"] or count == turns:
                end = ("hold", "public_failure" if e["fixable"] else "unknown_check")
    require(end == (path["op"], path["reason"]) and len(calls) == count and
            used == len(tools) == len(events) and natural(path["remaining"]) and
            path["remaining"] == funds and path["question"] == question and
            path["files"] == (files if path["op"] == "submit" else {}), uid + " terminal state")
    return amounts(path)
