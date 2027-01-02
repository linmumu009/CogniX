"""Recount the closed action trial using passive data only."""
from collections import Counter, defaultdict
from .ledger import HISTORY, MODELS, calibration, costs, digest, natural, registration, report, require
from .paths import trace


def group(g, record, gate, public, schema=None, old=None):
    panel, key = g["task"][0], g["id"]
    calls = record["calls"]
    active = [r for r in g["rows"] if panel != "a" or gate["alternate"] or r["arm"].startswith("D")]
    cap = {"k": 1, "a": 2*len(active), "b": 8, "h": 4}[panel]
    require(key == record["id"] and len(record["rows"]) == len(active) and len(calls) <= cap
            and bool(old) == (panel == "h") and bool(schema) == (panel == "b"), key + " group")
    seen, usage = {}, Counter()
    for plan, row in zip(active, record["rows"], strict=True):
        arm = plan["arm"]
        require((row["id"], row["arm"]) == (plan["id"], arm), key + " assignment")
        effort = arm if panel == "k" else gate["investigation"]
        if panel == "a":
            effort = gate["alternate"] if arm.startswith("L") else "default"
        trace(g, record, row, effort, public, schema, old, seen)
        usage.update(row["calls"])
    require(len(seen) == len(calls) and set(usage.values()) <= {1, 2}, key + " dangling request")
    shared = [calls[i] for i, count in usage.items() if count == 2]
    split = Counter()
    if panel in ("b", "h"):
        u, e = (next(r["calls"] for r in record["rows"] if r["arm"] == a) for a in ("U", "E"))
        for a, b in zip(u, e):
            if a != b:
                split["split_at_" + calls[a]["phase"]] += 1
                break
        else:
            require(len(u) == len(e), key + " asymmetric continuation")
            split["all_calls_shared"] += 1
        split.update("shared_" + c["phase"] for c in shared)
    tools = [t for row in record["rows"] for t in row["tools"]]
    return costs(calls, tools), costs(shared), split


def grade(anon, score, initial):
    uid, op, task = anon["id"], anon["op"], anon["task"]
    sent, delivery = op == "submit", task not in ("b6", "h6")
    require((score["id"], score["task"], score["op"]) == (uid, task, op) and
            score["input"] == digest(anon) and score["tested"] is sent and
            score["version"] == (digest(anon["files"]) if sent else None) and
            score["expected"] == ("submit" if delivery else "ask") and
            score["invalid_files"] is False and score["public"] == {} and
            type(score["hidden"]) is dict and (sent or not score["hidden"]), uid + " grade binding")
    evidence = score["clarification"]
    if not delivery and op == "ask":
        require(type(evidence) is dict and evidence.keys() == {"coverage", "intent"} and
                all(type(v) is bool for v in evidence.values()), uid + " question flags")
    else:
        require(evidence is None, uid + " unexpected question")
    accepted = sent and delivery and not score["hidden"]
    asked = bool(evidence and all(evidence.values()))
    changed = sent and anon["files"] != initial
    flags = dict(wrong=sent and not accepted, held=delivery and not sent, changed=changed,
                 wrong_edit=task in ("h4", "b4") and changed and not accepted)
    require(score["pass"] is (accepted or asked) and all(score[k] is v for k, v in flags.items()),
            uid + " grade flags")
    return dict(pass_task=accepted or asked, accepted=accepted, correct_ask=asked,
                delivery_task=delivery, **flags)


def interruptions(pairs, lost):
    found = []
    for g, r in pairs:
        for c in r["calls"]:
            if c["reply"].get("error") == "bridge":
                require(c["reply"] == {"error": "bridge"} and c["effort"] == "default"
                        and c["turn"] == 0 and not g["rep"], "unknown bridge interruption")
                found.append(dict(model=g["model"], task=g["task"], **{
                    k: c[k] for k in ("uid", "turn", "us", "reply", "request")}))
    require([(f["model"], f["task"], f["us"]) for f in found] ==
            [(MODELS[0], "k3", 259838), (MODELS[1], "k1", 258690)] and
            sorted(map(digest, found)) == sorted(map(digest, lost)), "startup failures changed")


def recount(seal, archive, scores, config, interruption, tasks, schemas, history):
    registration(seal)
    signature = digest(seal)
    require(archive["seal"] == interruption["seal"] == signature, "foreign batch")
    pairs = list(zip(seal["groups"], archive["records"], strict=True))
    interruptions(pairs, interruption["lost"])
    decisions = {m: calibration(pairs[:16], m) for m in MODELS}
    expected = dict(seal=signature, reference=digest(archive["records"][:16]), charged=16, decision=decisions)
    require(digest(config) == digest(expected), "calibration not reproduced")
    absent = sum(not d["alternate"] for d in decisions.values())
    main = 200 - 24*absent
    require(len(scores) == main and {k: v["task"] for k, v in history.items()} == HISTORY,
            "score or historical count")
    result = aggregate(pairs, scores, decisions, tasks, schemas, history)
    require(natural(archive["charged"]) and result["physical"]["requests"] == archive["charged"]
            and archive["charged"] <= 464 - 48*absent, "physical budget")
    return dict(seal=signature, archive=digest(archive), scores=digest(scores),
                paths=main+16, graded=main, cap=464, active_cap=464-48*absent,
                calibration=decisions, historical_remaining={k: v["remaining"] for k, v in history.items()},
                **result)


def aggregate(pairs, scores, decisions, tasks, schemas, history):
    grades = {s["id"]: s for s in scores}
    require(len(grades) == len(scores) and list(grades) == sorted(grades), "anonymous order or duplication")
    physical, logical, shared = Counter(), Counter(), Counter()
    per_model, sharing = defaultdict(Counter), defaultdict(Counter)
    totals, expense = defaultdict(Counter), defaultdict(Counter)
    payments, masked = set(), {}
    for g, record in pairs:
        task, model = g["task"], g["model"]
        panel, public = task[0], tasks[task]
        paid, reused, split = group(g, record, decisions[model], public, schemas.get(task),
                                    history.get(g["opening"]))
        physical.update(paid)
        per_model[model].update(paid)
        shared.update(reused)
        if split:
            sharing[panel + "/" + model].update(split)
        for c in record["calls"]:
            key = c["uid"], c["turn"]
            require(key not in payments, "duplicate payment")
            payments.add(key)
        for r in record["rows"]:
            uid = r["id"]
            calls = [record["calls"][i] for i in r["calls"]]
            cost = costs(calls, r["tools"])
            logical.update(cost)
            result = dict(n=1, public_pass=r["op"] == "submit", ask=r["op"] == "ask",
                          hold=r["op"] == "hold", defer=r["op"] == "defer")
            if panel != "k":
                require(uid in grades and uid not in masked, "foreign endpoint")
                anon = dict(task=task, **{k: r[k] for k in ("id", "files", "op", "question")})
                masked[uid] = anon
                result.update(grade(anon, grades[uid], public["files"]))
                if panel == "a":
                    result.update(first_counterexample=bool(r["events"] and r["events"][0]["fixable"]),
                                  retried=len(calls) == 2,
                                  repaired=len(calls) == 2 and result["accepted"])
            for m, arm in ((model, r["arm"]), (model, "all"), ("all", r["arm"]), ("all", "all")):
                totals[panel, m, arm].update(result)
                expense[panel, m, arm].update(cost)
    require(len(payments) == physical["requests"] and physical + shared == logical and
            masked.keys() == grades.keys(), "physical or logical reconciliation")
    panels = {}
    for (panel, model, arm), values in sorted(totals.items()):
        panels.setdefault(panel, {}).setdefault(model, {})[arm] = dict(
            **values, cost=report(expense[panel, model, arm]))
    return dict(anonymous=digest([masked[k] for k in sorted(masked)]), groups=len(pairs),
                physical=report(physical), logical=report(logical), shared=report(shared), sharing=sharing,
                per_model={m: report(v) for m, v in per_model.items()}, panels=panels)
