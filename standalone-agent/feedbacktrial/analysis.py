"""Analyse the frozen experiment. A second opportunity and evidence are separate interventions."""
from collections import Counter, defaultdict
from itertools import product
from statistics import median
from discovery.record import digest
from .design import MODELS, ARMS, bank, check
from .observations import mismatches

METER = "input cached output reasoning tokens ms".split()
STATUS = ("good", "ask", "wrong", "held")
TIERS = ("three", "extended")


def bill(calls, tools):
    cost = dict(
        requests=len(calls),
        us=sum(c["us"] for c in calls),
        tool_us=sum(m["us"] for m in tools),
        cells=sum(m["cells"] for m in tools),
    )
    for k in METER:
        cost[k] = sum(c["reply"].get(k, 0) for c in calls)
        cost[k + "_missing"] = sum(k not in c["reply"] for c in calls)
    cost["length"] = sum(c["issue"] == "length" for c in calls)
    return cost


def derive(bundle, readings, additional):
    seal, gate, archive, scores = bundle
    marks = {v["id"]: v for v in scores}
    cases = bank()
    extra = additional["outcomes"].get("extra", {})
    rows = []
    physical = defaultdict(Counter)
    for g, r in zip(seal["groups"], archive["records"], strict=True):
        base = r["base"]
        calls = r["calls"]
        initial = base["used"] if g["panel"] != "h" else 0
        measured = r.get("measure", {})
        points = measured.get("points", [])
        tools = base["tools"] + [m for v in r["rows"] if not v["shared"] for m in v["tools"]]
        real = bill(calls, tools)
        real["measure_us"] = measured.get("us", 0)
        real["measure_cells"] = len(points)
        for label in ("all", g["panel"], g["model"]):
            physical[label].update(real)
        if g["panel"] == "k":
            continue
        draft = measured.get("version")
        exposures = mismatches(measured)
        for v in r["rows"]:
            mark = marks.pop(v["id"])
            op = v["op"]
            check(mark["op"] == op, "different endpoint")
            success = bool(mark["pass"])
            good = success and op == "submit"
            ask = success and op == "ask"
            wrong = mark["wrong"]
            held = not success and not wrong
            check(good + ask + wrong + held == 1, "bad categories")
            reviewed = v["call"] is not None
            own = calls[:initial] + ([calls[v["call"]]] if reviewed else [])
            last = readings[g["id"]].get(mark["version"], {})
            if op == "submit":
                check(last and len(last["points"]) == len(points), "unverified final")
            fixes = regress = persist = unresolved = 0
            if last:
                for a, b in zip(points, last["points"], strict=True):
                    check(digest(a["x"]) == digest(b["x"]), "misaligned input")
                    if a["status"] == "unknown" or b["status"] == "unknown":
                        unresolved += 1
                        continue
                    old = a["status"] in ("new", "remains")
                    bad = b["status"] in ("new", "remains")
                    fixes += int(old and not bad)
                    regress += int(not old and bad)
                    persist += int(old and bad)
            failures = extra.get(v["id"], {})
            check((v["id"] in extra) == (op == "submit" and g["panel"] == "n"), "extra coverage")
            rows.append(
                dict(
                    id=v["id"],
                    group=g["id"],
                    arm=v["arm"],
                    panel=g["panel"],
                    rep=g["rep"],
                    task=g["task"],
                    repo=cases[g["task"]].repo,
                    origin=g["origin"],
                    model="Q" if g["model"] == MODELS[0] else "D",
                    mode=r["mode"],
                    need=mark["expected"],
                    used=base["used"],
                    op=op,
                    why=v["why"],
                    good=good,
                    ask=ask,
                    wrong=wrong,
                    held=held,
                    success=success,
                    wrong_edit=mark["wrong_edit"],
                    changed=mark["changed"],
                    bad_ask=op == "ask" and not ask,
                    eligible=not r["ineligible"],
                    draft=draft is not None,
                    revised=bool(reviewed and op == "submit" and mark["version"] != draft),
                    reviewed=reviewed,
                    shared=bool(v["shared"]),
                    shown=v["shown"],
                    available=base["remaining"],
                    remaining=v["remaining"],
                    known=sum(p["known"] for p in points),
                    comparable=len(points),
                    evidence=measured.get("state", "no_draft"),
                    exposed=bool(exposures),
                    known_hit=any(p["known"] for p in exposures),
                    fresh_hit=any(not p["known"] for p in exposures),
                    draft_conflicts=len(exposures),
                    fixed=fixes,
                    regress=regress,
                    persist=persist,
                    unknown=unresolved,
                    conflict=bool(mismatches(last)),
                    binding=mark["version"],
                    extra_fail=bool(failures),
                    both=good and not failures,
                    strong_wrong=bool(wrong or (good and failures)),
                    public_failed=bool(mark["public"]),
                    hidden_failed=bool(mark["hidden"]),
                    hidden_new=bool(mark["regressions"]["hidden"]),
                    **bill(own, base["tools"] + v["tools"]),
                )
            )
    check(not marks and len(rows) == 552, "missing endpoint")
    return dict(
        rows=rows,
        physical={k: dict(v) for k, v in physical.items()},
        calibration=digest(gate),
        scores=digest(scores),
        archive=digest(archive),
    )


def grouped(rows):
    groups = defaultdict(dict)
    for x in rows:
        check(x["arm"] not in groups[x["group"]], "duplicate arm")
        groups[x["group"]][x["arm"]] = x
    check(all(set(row) == set(ARMS) for row in groups.values()), "incomplete pair")
    return list(groups.values())


def available(p, tier):
    check(tier in TIERS, "unknown action tier")
    return p["eligible"] and (tier == "extended" or p["used"] == 2)


def policy(group, arm, tier, trigger=""):
    """Select an actually sampled endpoint. No lookup of an acceptance score is allowed."""
    check(arm in tuple(ARMS), "invalid arm")
    if trigger:
        check(trigger in ("K", "A") and arm in (trigger, "S"), "unsupported trigger")
    p = group["P"]
    if not available(p, tier):
        return p
    if trigger:
        if not p["known_hit" if trigger == "K" else "exposed"]:
            return p
    return group[arm]


def result(rows):
    sums = (
        "good ask wrong held wrong_edit success bad_ask revised reviewed shown requests "
        "input cached output reasoning tokens us ms tool_us cells length fixed regress persist "
        "unknown conflict extra_fail both strong_wrong hidden_new"
    ).split()
    out = {k: sum(x[k] for x in rows) for k in sums}
    out.update(
        n=len(rows),
        deliverable=sum(t["need"] == "submit" for t in rows),
        missed=sum(t["wrong"] and not t["conflict"] for t in rows),
        caught=sum(t["wrong"] and t["conflict"] for t in rows),
        false_stop=sum(t["good"] and t["conflict"] for t in rows),
        submitted=sum(t["op"] == "submit" for t in rows),
    )
    for k in METER:
        out[k + "_missing"] = sum(x[k + "_missing"] for x in rows)
    known = [x["ms"] for x in rows if not x["ms_missing"]]
    out["median_ms"] = median(known) if known else None
    check(sum(out[k] for k in STATUS) == len(rows), "unbalanced results")
    return out


def signed(a, b, key):
    """Paired descriptive differences with the whole upstream project as one unit."""
    changes = Counter()
    wins = losses = 0
    for x, y in zip(a, b, strict=True):
        check(x["group"] == y["group"] and x["repo"] == y["repo"], "not paired")
        change = int(y[key]) - int(x[key])
        changes[x["repo"]] += change
        wins += int(change > 0)
        losses += int(change < 0)
    total = sum(changes.values())
    ds = [d for d in changes.values() if d]
    tail = sum(
        abs(sum(u * v for u, v in zip(sign, ds))) >= abs(total)
        for sign in product((-1, 1), repeat=len(ds))
    )
    leave = [total - c for c in changes.values()]
    return dict(
        n=len(a),
        plus=wins,
        minus=losses,
        same=len(a) - wins - losses,
        net=total,
        repositories=len(changes),
        deltas=dict(changes),
        nonzero=len(ds),
        omit_min=min(leave, default=None),
        omit_max=max(leave, default=None),
        p=tail / (2 ** len(ds)),
    )


def contrast(a, b):
    out = {
        key: signed(a, b, key)
        for key in ("good", "success", "wrong", "wrong_edit", "both", "strong_wrong")
    }
    out.update(
        gained=sum(x["wrong"] and y["good"] for x, y in zip(a, b)),
        harmed=sum(x["good"] and y["wrong"] for x, y in zip(a, b)),
        good_to_hold=sum(x["good"] and y["held"] for x, y in zip(a, b)),
        wrong_to_hold=sum(x["wrong"] and y["held"] for x, y in zip(a, b)),
    )
    return out


def breakdown(groups, tier):
    p = [g["P"] for g in groups]
    arms = {a: [policy(g, a, tier) for g in groups] for a in ARMS}
    counts = {a: result(xs) for a, xs in arms.items()}
    for a in "KA":
        counts[a]["retest_points"] = sum(
            x["comparable" if a == "A" else "known"] for x in p if available(x, tier)
        )
    pairs = {a + b: contrast(arms[a], arms[b]) for a, b in ("PS", "PK", "PA", "SK", "SA", "KA")}
    triggered = {}
    for trigger in "KA":
        subset = {a: [policy(g, a, tier, trigger) for g in groups] for a in ("S", trigger)}
        triggered[trigger] = dict(
            arms={a: result(rs) for a, rs in subset.items()},
            pairs=contrast(subset["S"], subset[trigger]),
        )
    return dict(arms=counts, pairs=pairs, triggered=triggered)


def panels(data):
    summaries = {}
    for panel in "nh":
        groups = grouped([r for r in data["rows"] if r["panel"] == panel])
        for tier in TIERS:
            subsets = defaultdict(list)
            for g in groups:
                p = g["P"]
                labels = [
                    "all",
                    p["model"],
                    p["mode"],
                    "round" + str(p["rep"]),
                    p["model"] + "-" + p["mode"],
                    "task-" + p["task"],
                ]
                if p["draft"]:
                    labels.append("draft")
                if available(p, tier):
                    labels += ["eligible", "used" + str(p["used"])]
                    if p["wrong"]:
                        labels.append("originally_wrong")
                    if p["exposed"]:
                        labels.append("exposed")
                    if p["known_hit"]:
                        labels.append("known_hit")
                    if p["good"]:
                        labels.append("originally_good")
                for label in labels:
                    subsets[label].append(g)
            summaries[panel + "-" + tier] = {
                label: breakdown(items, tier) for label, items in subsets.items()
            }
    return summaries


def confirm(data, independent, summary):
    keys = ["requests", "us", "tool_us", *METER, *[k + "_missing" for k in METER]]
    for name, b in data["physical"].items():
        other = independent["physical"][name]
        for key in keys + ["measure_us", "measure_cells"]:
            expected = other[key] - (other["measure_us"] if key == "tool_us" else 0)
            check(b[key] == expected, "disagree on " + name + " " + key)
    for tier in TIERS:
        for panel in "nh":
            for arm, b in summary[panel + "-" + tier]["all"]["arms"].items():
                other = independent["logical"][tier][panel][arm]
                for key in keys[2:] + ["requests", "good", "wrong", "wrong_edit", "shown"]:
                    check(b[key] == other[key], f"wrong {tier}/{panel}/{arm}/{key}")
                check(
                    b["ask"] == other["needed_ask"]
                    and b["bad_ask"] + b["ask"] == other["ask"]
                    and b["held"] == other["other"] + b["bad_ask"],
                    "wrong questions",
                )
                check(
                    b["reviewed"] == other["reviews"]
                    and b.get("retest_points", 0) == other["retest_points"],
                    "wrong opportunities",
                )
    print("independent accounting and both opportunity limits match", flush=True)
