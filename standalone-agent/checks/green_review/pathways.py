"""Attribute misses, false alarms and costs to observable stages of review."""

from __future__ import annotations

from collections import Counter
from checks.engineering.ledger import check
from checks.responsibility.grading import costs
from engineering.runner import Data, failures
from .outcomes import total


def review(x: Data) -> Data:
    row = x["row"]
    active = row["arms"]["discover"]
    rounds = active["investigations"]
    score = x["arms"]["discover"]
    first = rounds[0]
    rec = first["recommend"]
    check((rec == "repair") == bool(x["arms"]["reading"]["alert"]), "shared decision differs")
    results = [p for r in rounds for p in r["results"]]
    clear = sum(p["status"] == "clear" for p in results)
    red = sum(p["status"] == "witness" for p in results)
    check(bool(red) == active["alert"], "unearned alarm")
    early = any(p["status"] == "witness" for p in first["results"])
    matched = score["clear_sibling"]
    request = next(c for c in row["calls"] if c["purpose"] == "design")
    if not score["bad"]:
        status = "false_alarm" if red else "quiet"
    elif not red:
        if not results:
            status = "no_probes" if "plan" in request["reply"] else "missing_design"
        else:
            status = "clear_only" if clear else "unusable"
    elif score["clean"]:
        status = "repaired"
    else:
        status = "unresolved" if score["held"] else "other_failure"
    return {
        "decision": rec,
        "path": status,
        "probes": len(results),
        "witnesses": red,
        "clear": clear,
        "measurable": int(bool(red + clear)),
        "first": int(early),
        "refined": int(len(rounds) > 1),
        "later": int(bool(red) and not early),
        "paired_evidence": matched,
        "no_opinion": int(rec == "unavailable"),
        "request_status": request["reply"].get(
            "error", "ok" if "plan" in request["reply"] else "end"
        ),
    }


def pathways(data: list[Data]) -> Data:
    probes = Counter()
    kinds = Counter()
    repeats = Counter()
    alarm = Counter()
    flows = Counter()
    measurements = []
    routes = Counter()
    repairs = Counter()
    fixed_screen = Counter()
    alerts = Counter()
    for x in data:
        r = x["row"]
        grade = x["grade"]
        arm = r["arms"]["discover"]
        s = x["arms"]["discover"]
        read = x["arms"]["reading"]
        fixed = x["arms"]["fixed"]
        check(read["bad"] == s["bad"] == fixed["bad"], "different risk")
        detail = review(x)
        state = "bad" if s["bad"] else "good"
        disposition = "alarm" if s["alert"] else "pass"
        alarm[state + "." + detail["decision"] + "." + disposition] += 1
        flows[detail["path"]] += 1
        measurements.append({k: v for k, v in detail.items() if type(v) is int})
        fixed_screen[state + "." + ("found" if fixed["alert"] else "miss") + "." + disposition] += 1
        routes[
            arm["outcome"] + "." + ("clean" if s["clean"] else "held" if s["held"] else "escape")
        ] += 1

        if s["alert"]:
            alerts["repaired" if s["fixed"] else "not_repaired"] += 1
            alerts["unchanged" if not read["alert"] else "also_suspected"] += 1
            alerts["matched" if s["clear_sibling"] else "other"] += 1
        for i, step in enumerate(arm["investigations"]):
            for j, (test, p) in enumerate(zip(step["experiments"], step["results"], strict=True)):
                status = p["status"]
                probes[status] += 1
                kind = test.get("kind") if isinstance(test, dict) else None
                kind = kind if kind in ("contract", "legacy") else "other"
                kinds[kind + "." + status] += 1
                if grade["opposite"] and status in ("witness", "clear"):
                    other = grade["opposite"][i][j]["status"]
                    repeats[state + "." + status + "." + other] += 1
        for e in arm["attempts"]:
            if "invalid" in e:
                msg = "invalid"
            elif failures(e["public"]):
                msg = "public_failed"
            elif any(p["status"] != "clear" for p in e["again"]):
                msg = "local_failed"
            else:
                msg = "shipped_clean" if s["clean"] else "shipped_failed"
            repairs[e["kind"] + "." + msg] += 1
    return {
        "flow": dict(flows),
        "experiments": dict(probes),
        "opposite": dict(repeats),
        "rec_vs_alarm": dict(alarm),
        "fixed_vs_alarm": dict(fixed_screen),
        "kind": dict(kinds),
        "measurements": total(measurements),
        "repairs": dict(repairs),
        "result": dict(routes),
        "alerts": dict(alerts),
        "use": {
            p: costs(
                [
                    c
                    for x in data
                    for c in x["row"]["calls"]
                    if c["purpose"] == p and c["arm"] == "discover"
                ]
            )
            for p in ("design", "refine", "repair")
        },
    }


def localization(data: list[Data], report: Data) -> Data:
    out = {}
    refs = {x["key"]: x for x in data}
    for arm in ("discover", "fixed"):
        rows = [it for it in report["tests"] if it["arm"] == arm and it["key"] in refs]
        check(len(rows) == sum(x["arms"][arm]["alert"] for x in data), "missing local test")
        counts = Counter()
        for it in rows:
            a = it["deployed"]
            b = it["size_first"]
            counts.update(
                n=1,
                order=int(it["changed_order"]),
                located=int(it["status"] == "localized"),
                diagnosis=it["locating"],
                withdrawn=int(it["withdrawn"]),
                different=int(a.get("result") != b.get("result")),
            )
            for name, unit in (("deployed", a), ("simple", b)):
                for k, n in unit["cost"].items():
                    counts[name + "_" + k] += n
                counts[name + "_tries"] += len(unit["tried"])
                counts[name + "_approved"] += int("result" in unit)
                counts[name + "_pass"] += int(unit.get("result", {}).get("pass", False))
            check(
                "result" not in a or a["result"] == refs[it["key"]]["grade"][arm],
                "wrong local grade",
            )
        out[arm] = {"counts": dict(counts), "status": dict(Counter(x["status"] for x in rows))}
    return out
