"""No downstream oracle runs during collection. Every score follows a paid-path replay."""
from __future__ import annotations
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from checks.engineering.ledger import check, text_hash
from checks.engineering_review.review import independent_lines
from checks.green_review.independent import command, backed_out
from checks.green_review.outcomes import price, outcome
from checks.green_review.compatibility import publish_or_check
from checks.responsibility.grading import tally, costs, paired_signs, totals
from discovery.record import digest
from engineering.workspace import revision
from . import ledger, calibration, runtime, tickets, campaign

GRADES = ledger.HERE / "grades.json"
BROWSER = ledger.HERE / "engine.json"
OBSERVED = campaign.ARMS_ALL
PROJECTIONS = ("fixed_discover", "fixed_short", "selective")
LENSES = ("full", "upstream", "behavior")
PANELS = ("historical", "fresh")


def independent(row):
    key = row["trial"]["name"]
    ticket = tickets.get(key)
    if row["trial"]["start"] == "sample":
        if "candidate" not in row:
            check(not row["arms"] and row.get("not_admitted"), "lost initial")
            return {}
        initial = independent_lines(ticket.base, command(row, "initial", "generate"))
        check(revision(initial) == row["candidate"], "different initial")
        if not row["arms"]:
            check("not_admitted" in row, "missing screening")
            return {"candidate": initial}
    else:
        initial = tickets.paired(key, row["trial"]["start"] == "fault")
    check(
        revision(initial) == row["initial"] and set(row["arms"]) == set(OBSERVED),
        "missing arm or version",
    )
    out = {"initial": initial}
    for a, s in row["arms"].items():
        check(
            s["arm"] == a and s["initial"] == row["initial"] and s["binding"] == row["binding"],
            "unmatched start",
        )
        check(
            set(s["public"]) == set(ticket.public) and set(s["public"].values()) == {"pass"},
            "not green",
        )
        last = initial
        for step in s["attempts"]:
            if "invalid" in step:
                check(s["outcome"] == "hold", "released invalid attempt")
                continue
            if step["kind"] == "revert":
                last = backed_out(ticket.base, initial, step["hunk"])
            else:
                last = independent_lines(initial, command(row, a, "repair"))
            check(revision(last) == step["revision"], "different attempted edit")
        for rnd in s["investigations"]:
            for p, r in zip(rnd["experiments"], rnd["results"], strict=True):
                check(r["binding"] == row["binding"] and r["probe"] == digest(p), "foreign claim")
                if r["status"] == "witness":
                    check(digest(r["observations"]) == digest(r["repeated"]), "not replicated")
        changed = s["outcome"] in ("revert", "model")
        final = last if changed else initial
        check(s["final"] == revision(final) and (initial != final) == changed, "different outcome")
        out[a] = final
    check(out["public"] == initial, "direct acceptance changed patch")
    return out


def verify(t, r, engine=None):
    paid = iter(r["calls"])
    if engine:
        engine.stage = "start"
        engine.key = t.key

    def use(*_):
        a = next(paid)
        return {k: a[k] for k in ("us", "debit", "reply")}

    replay, versions = campaign.play(t, use, r["contract"], engine, r["times"])
    check(next(paid, None) is None and digest(replay) == digest(r), "changed trajectory " + t.key)
    independent_versions = independent(r)
    for k, f in independent_versions.items():
        check(f == versions[k], "independent reconstruction differs")
    grade = {"key": t.key, "receipt": digest(r)}
    if not r["arms"]:
        grade["excluded"] = r["not_admitted"]
        return grade
    vm = runtime.lab(engine)
    if engine:
        engine.stage = "grade"
    scored = {}
    for a in ("initial", *OBSERVED):
        f = versions[a]
        rev = revision(f)
        if rev not in scored:
            scored[rev] = calibration.evaluate(t.name, f, vm.tests)
        grade[a] = scored[rev]
        check(not grade[a]["public"], "lost acceptance " + t.key)
    check(not grade["fixed"]["fixed"] or r["arms"]["fixed"]["outcome"] == "hold", "weakened fixed")
    grade["opposite"] = []
    if t.start != "sample":
        if engine:
            engine.stage = "opposite"
        check(grade["initial"]["pass"] == (t.start == "control"), "calibration mismatch")
        other = tickets.get(t.name).change(tickets.paired(t.name, t.start != "fault"))
        grade["opposite"] = [
            vm.study(other, q["experiments"]) for q in r["arms"]["discover"]["investigations"]
        ]
    return grade


def errors(g, lens):
    public = {"public." + x for x in g["public"]}
    extra = {"fixed." + x for x in g["fixed"]}
    hidden = {"hidden." + x for x in g["hidden"]}
    later = {"hidden." + runtime.LATER}
    if lens == "upstream":
        return public | (hidden & later)
    if lens == "behavior":
        return public | extra | (hidden - later)
    check(lens == "full", "unknown lens")
    return public | extra | hidden


def policies(row, g):
    raw = {a: tally(row, g, a) for a in OBSERVED}
    paths = {
        a: {"arm": a, "alarm": d["alert"], "state": row["arms"][a]["outcome"], "price": price(d)}
        for a, d in raw.items()
    }

    def route(next_arm):
        if paths["fixed"]["alarm"]:
            return paths["fixed"]
        candidate = dict(paths[next_arm])
        if g[next_arm]["fixed"]:
            candidate["state"] = "hold"
        return candidate

    paths["fixed_discover"] = route("discover")
    paths["fixed_short"] = route("short")
    selected = paths["fixed_short"]
    if not raw["fixed"]["alert"] and raw["short"]["alert"]:
        # Only the short recommendation buys a full review. No edit is shared.
        base = paths["fixed_discover"]
        selected = {**base, "price": dict(Counter(base["price"]) + Counter(price(raw["short"])))}
        selected["price"] = {k: selected["price"].get(k, 0) for k in base["price"]}
    paths["selective"] = selected
    result = {}
    for lens in LENSES:
        start = errors(g["initial"], lens)
        result[lens] = {}
        for name, p in paths.items():
            a = p["arm"]
            e = outcome(start, errors(g[a], lens), p["alarm"], p["state"])
            if lens == "full" and name in raw:
                check(all(v == raw[a][k] for k, v in e.items()), "arithmetic mismatch")
            result[lens][name] = {**e, **p["price"]}
    return {"key": row["trial"]["key"], "observed": raw, "paths": paths, "scores": result}


def aggregate(rows, blocks):
    calls = [a for r in rows for a in r["calls"]]
    cost = costs(calls)
    result = {
        "amount": cost,
        "status": dict(
            Counter(a["reply"].get("error", "ok" if "plan" in a["reply"] else "end") for a in calls)
        ),
        "initial_generation": costs([a for a in calls if a["arm"] == "initial"]),
        "cumulative": {
            "requests": cost["requests"] + ledger.FIRST["requests"],
            "tokens": cost["total_tokens"] + ledger.FIRST["tokens"],
        },
        "items": [],
        "panels": {},
    }
    for r, g in zip(rows, blocks, strict=True):
        check(
            g["key"] == r["trial"]["key"] and g["receipt"] == digest(r),
            "different input to scoring",
        )
        if r["arms"]:
            result["items"].append({**r["trial"], "initial": r["initial"], **policies(r, g)})
    for panel in PANELS:
        items = [x for x in result["items"] if x["panel"] == panel]
        summary = {
            "n": len(items),
            "distinct": len({x["initial"] for x in items}),
            "eligible": sum(r["trial"]["panel"] == panel for r in rows),
        }
        if items:
            summary["observed"] = {
                a: totals([{"arms": x["observed"]} for x in items], a) for a in OBSERVED
            }
            for lens in LENSES:
                data = [{"name": x["name"], "arms": x["scores"][lens]} for x in items]
                summary[lens] = {
                    "totals": {a: totals(data, a) for a in (*OBSERVED, *PROJECTIONS)},
                    "comparison": {a: paired_signs(data, a) for a in ("fixed", "short", "reading")},
                }
        result["panels"][panel] = summary
    return result


def run(create=False, engine=None):
    rows = ledger.records()
    args = list(zip(campaign.schedule(), rows, strict=True))
    if engine:
        blocks = [verify(t, r, engine) for t, r in args]
    else:
        with ThreadPoolExecutor(4) as workers:
            blocks = list(workers.map(lambda x: verify(*x), args))
    data = {
        "receipts": text_hash(ledger.RECEIPTS),
        "seal": digest(ledger.locked()),
        "blocks": blocks,
        "report": aggregate(rows, blocks),
    }
    publish_or_check(GRADES, data, create)
    for panel, s in data["report"]["panels"].items():
        print(panel, s["n"], {a: z["clean"] for a, z in s.get("observed", {}).items()})
    print("cost", data["report"]["amount"])
    return data


def browser_check(create=False):
    from checks.engineering_v8 import browser
    from checks.green_review.engines import Engines

    with browser() as (version, execute):
        publish_or_check(calibration.SECOND, calibration.corroborate(execute), False)
        engine = Engines(execute)
        run(engine=engine)
        payload = {"grades": text_hash(GRADES), **engine.report()}
        print(version, engine.counters, len(engine.different), "differences")
        publish_or_check(BROWSER, payload, create)
