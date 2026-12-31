"""Audit the original workload, including rejected proposals and shared branch costs."""
from __future__ import annotations
from collections import Counter
from functools import lru_cache
from pathlib import Path
import json
from checks.engineering.ledger import check
from checks.tenth.ledger import locked, read, ARCHIVE, PHYSICAL, PATCHES, call_id
from checks.tenth.design import schedule, POLICIES, steps, LIMIT
from checks.tenth.sources import tree
from discovery.record import digest
from engineering.bridge import safe
from engineering.workspace import revision, TOOL_LIMIT
from integrated_agent.storage import sha

HERE = Path(__file__).resolve().parent
COUNTS = ("input_tokens", "output_tokens", "total_tokens")


def publish(path, data, create=False):
    if create:
        with path.open("x", encoding="utf8", newline="\n") as f:
            f.write(json.dumps(data, sort_keys=True, ensure_ascii=False, indent=2) + "\n")
    else:
        check(digest(json.loads(path.read_bytes())) == digest(data), "different " + path.name)


def cost(items):
    rows = list(items)
    out = {k: sum(r["reply"].get(k, 0) for r in rows) for k in COUNTS}
    return dict(
        out,
        calls=len(rows),
        unmetered=sum("total_tokens" not in r["reply"] for r in rows),
        model_us=sum(r["us"] for r in rows),
    )


def usage(row):
    calls = [c for s in row["stages"] for c in s["calls"]]
    total = cost(calls)
    shared = [c for c in calls if c["shared"]]
    return dict(
        total,
        paid=len(calls) - len(shared),
        shared=len(shared),
        wall_us=row["elapsed_us"] + sum(c["us"] for c in shared),
        tools=sum(len(s["actions"]) for s in row["stages"]),
        tests=sum(t["cells"] for s in row["stages"] for t in s["tests"]),
    )


def inspect_call(c, contract):
    d, a = c["debit"], c["reply"]
    check(safe(c) and d["contract"] == contract, "invalid deployment or unsafe receipt")
    check(all(type(a[k]) == int and a[k] >= 0 for k in COUNTS if k in a), "usage")
    if all(k in a for k in COUNTS):
        check(a["input_tokens"] + a["output_tokens"] == a["total_tokens"], "token accounting")
    check(type(c["us"]) == int and c["us"] >= 0 and 0 <= d["turn"] < LIMIT, "request position")
    check(sum(k in a for k in ["error", "end", "plan"]) == 1, "missing proposal or end status")


@lru_cache(maxsize=1)
def records():
    contract = locked()
    code = digest(contract)
    calls = {}
    for c in read(PHYSICAL):
        inspect_call(c, code)
        key = call_id(c)
        check(key not in calls, "duplicate charge")
        calls[key] = c
    patches = {}
    for p in read(PATCHES):
        check(sha(p["source"]) == p["sha"] and p["sha"] not in patches, "patch mismatch")
        patches[p["sha"]] = p["source"]
    used = set()
    debits = []
    shared = {}
    out = []
    for spec, row in zip(schedule(), read(ARCHIVE), strict=True):
        check(
            row["contract"] == code and row["trial"] == spec.describe() and safe(row),
            "different path",
        )
        expected = steps(spec.h)
        check(len(row["stages"]) == len(expected) or row["pending"], "missing handoff")
        files = tree(spec.h)
        version = revision(files)
        for i, (s, t) in enumerate(zip(row["stages"], expected)):
            check(s["base"] == version and s["authority"] == t.binding(), "revision drift")
            version = s["version"]
            check(len(s["actions"]) <= TOOL_LIMIT and len(s["calls"]) <= LIMIT, "budget")
            check(len(s["model_actions"]) == len(s["actions"]), "missing decisions")
            native = spec.arm not in POLICIES
            check(native == (s["client"] is not None), "wrong client")
            if not s["error"]:
                check(
                    s["ready"] and s["actions"][-1]["status"] == "submitted", "unverified delivery"
                )
                if native:
                    check(s["client"] == dict(exit=0, ack=True, errors=[]), "bad closure")
                    check(
                        s["wire"] == ["model", "tool"] * len(s["actions"]) + ["model"], "wire order"
                    )
            if native:
                check(all(s["model_actions"]), "unrequested native automation")
            for j, r in enumerate(s["calls"]):
                key = r["ref"]
                c = calls[key]
                d = c["debit"]
                tag = (spec.block, i, j, d["request"])
                check(d["stage"] == i and d["turn"] == j, "call shift")
                check(0 <= r["kept"] <= r["at"] <= len(s["actions"]), "history")
                if r["shared"]:
                    check(not native and shared.get(tag) == key, "invalid cross-arm reuse")
                else:
                    check(key == f"{spec.key}-{i}-{j}", "missing charge")
                    debits.append(key)
                    if not native:
                        check(
                            tag not in shared and d["context"] == digest("") and d["chars"] == 0,
                            "duplicate or contaminated",
                        )
                        shared[tag] = key
                r.update(c)
            model = [a for a, flag in zip(s["actions"], s["model_actions"], strict=True) if flag]
            plans = [c["reply"]["plan"] for c in s["calls"] if "plan" in c["reply"]]
            check([a["plan"] for a in model] == plans[: len(model)], "model action mismatch")
            check(len(model) == len(plans) or bool(s["error"]), "model action dropped")
        check(row["delta"].keys() <= files.keys(), "undeclared write")
        used.update(row["delta"].values())
        row["delta"] = {n: patches[k] for n, k in row["delta"].items()}
        if not row["pending"]:
            check(revision(files | row["delta"]) == version, "final copy mismatch")
        out.append(row)
    check(debits == list(calls) and used == patches.keys(), "orphan artifact")
    check(len(debits) <= contract["call_cap"], "physical budget")
    check(cost(list(calls.values())[:-1])["total_tokens"] < contract["token_stop"], "late charge")
    return out


def account():
    rows = records()
    logical = [c for row in rows for s in row["stages"] for c in s["calls"]]
    paid = [c for c in logical if not c["shared"]]
    return dict(
        paths=len(rows),
        stages=sum(len(row["stages"]) for row in rows),
        logical=cost(logical),
        physical=cost(paid),
        provider_errors=dict(
            Counter(
                c["reply"]["error"]
                for c in paid
                if "error" in c["reply"] and "origin" not in c["reply"]
            )
        ),
        local_gaps=[c["ref"] for c in paid if c["reply"].get("origin") == "local_gap_marker"],
        failures=dict(Counter(s["error"] for row in rows for s in row["stages"] if s["error"])),
        archive=digest([digest(row) for row in rows]),
    )
