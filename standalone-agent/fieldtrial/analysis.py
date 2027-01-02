"""Open the key only after independent scoring. Shared-prefix costs are attributed explicitly."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from datetime import datetime
from fractions import Fraction
from itertools import product
from math import ceil
from statistics import median

from discovery.record import digest, load
from .contract import BATCH, HERE, ARMS, T, MODELS, check
from .campaign import flatten
from .engine import paths
from .evaluation import CLOSED, EXT, SHADOW, publish, verified, shadow_input

REPOS = {
    "a1": "date-fns",
    "a2": "yallist",
    "a3": "picomatch",
    "a4": "dedent",
    "a5": "balanced-match",
    "a6": "tinyqueue",
    "b1": "bytes",
    "b2": "classnames",
    "b3": "ms",
    "b4": "is-number",
    "b5": "is-number",
    "b6": "pretty-bytes",
}
FIELDS = ("input", "output", "tokens", "cached", "reasoning", "ms")
ANALYSIS = BATCH / "analysis.json"


def by_id(rows):
    x = {r["id"]: r for r in rows}
    check(len(x) == len(rows), "duplicate anonymous result")
    return x


def cost(calls, tools):
    """Unknown charges or provider fields are counted, never silently converted to zero."""
    result = {k: sum(c["reply"].get(k, 0) for c in calls) for k in FIELDS}
    result["unknown"] = {k: sum(k not in c["reply"] for c in calls) for k in FIELDS}
    result.update(
        requests=len(calls),
        call_us=sum(c["us"] for c in calls),
        tool_runs=len(tools),
        cells=sum(t["cells"] for t in tools),
        tool_us=sum(t["us"] for t in tools),
    )
    result["elapsed_us"] = result["call_us"] + result["tool_us"]
    return result


def retried_after_check(path):
    calls, events = path["calls"], path["events"]
    return bool(
        len(calls) == 2
        and calls[0]["phase"] in ("decision", "optional")
        and events
        and events[0]["kind"] == "check"
        and events[0]["fixable"]
    )


def split(records, schedule, grades, extra, shadows):
    out = []
    for g, group in zip(schedule, records, strict=True):
        panel, shared = g["task"][0], group["shared"]
        for n, (trial, r) in enumerate(zip(g["rows"], group["rows"], strict=True), 1):
            key = r["id"]
            check(key == trial["id"], "blind label swapped")
            score = grades[key]
            check(score["op"] == r["op"] and score["task"] == g["task"], "blind task mismatch")
            local = r["calls"]
            steps = ([shared] if shared else []) + [r]
            calls = [c for s in steps for c in s["calls"]]
            tools = [e for s in steps for e in s["tools"]]
            expense = cost(calls, tools)
            check(expense["output"] <= T, "output above the registered ceiling")
            delivery = score["expected"] == "submit"
            success = score["pass"]
            accepted = delivery and success
            diagnostics = [(c["phase"], c["issue"]) for c in calls if c["issue"]]
            limits = [c["limit"] for c in calls]
            realized = [c["reply"].get("output") for c in calls]
            ext = extra.get(key)
            shadow = shadows.get(key)
            check((panel == "a") == bool(ext) and (panel == "b") == bool(shadow), "lost supplement")
            note_fail = bool(local and local[0]["phase"] == "note" and local[0]["issue"])
            retry = retried_after_check(r)
            prefix = shared["reason"] if shared else ""
            row = dict(
                id=key,
                task=g["task"],
                model=g["model"],
                rep=g["rep"],
                panel=panel,
                repo=REPOS.get(g["task"], g["task"]),
                group=g["id"],
                order=n,
                arm=trial["arm"],
                op=r["op"],
                reason=r["reason"],
                delivery_task=delivery,
                accepted=accepted,
                correct_ask=success and not delivery,
                pass_task=success,
                wrong=score["wrong"],
                wrong_edit=score["wrong_edit"],
                hold=score["held"],
                changed=score["changed"],
                version=score["version"],
                hidden=sorted(score["hidden"]),
                extra_errors=sorted(ext["errors"]) if ext else [],
                extended=bool(accepted and ext and not ext["errors"]),
                note_failed=note_fail,
                repaired=retry and accepted,
                retried=retry,
                prefix=prefix,
                limits=limits,
                realized=realized,
                diagnostics=[list(t) for t in diagnostics],
                cost=expense,
                issues=dict(Counter(p + "_" + v for p, v in diagnostics)),
            )
            if shadow:
                row["observation"] = {
                    k: shadow[k]
                    for k in (
                        "queries",
                        "valid",
                        "hits",
                        "correct",
                        "predicted",
                        "unknown",
                        "checked",
                        "blocked",
                        "block",
                        "first_valid",
                        "first_hits",
                        "first_queries",
                        "first_predicted",
                        "first_correct",
                        "later_queries",
                        "later_hits",
                        "splits",
                        "aligned",
                        "comparable_actions",
                        "distinct_valid",
                        "provisional",
                        "final_action",
                    )
                }
                row["extra_probe"] = bool(shadow["later_queries"])
                first = [d for d in shadow["details"] if d["phase"] == "shared"]
                row["first_distinct"] = len({d["point"] for d in first if d["valid"]})
                row["first_request"] = local[0]["request"] if local else None
                row["first_action"] = (
                    local[0]["reply"].get("data", {}).get("action", "") if local else None
                )
                row["later_discovery"] = bool(shadow["later_hits"] and not shadow["first_hits"])
                row["updated_choice"] = bool(
                    shadow["provisional"]
                    and shadow["final_action"] in ("keep", "change", "ask")
                    and shadow["provisional"] != shadow["final_action"]
                )
            out.append(row)
    check(len(out) == 176 == len({x["id"] for x in out}), "row count")
    return out


def overview(rows):
    costs = [r["cost"] for r in rows]
    tally = {
        k: sum(bool(r[k]) for r in rows)
        for k in (
            "pass_task",
            "accepted",
            "correct_ask",
            "wrong",
            "wrong_edit",
            "hold",
            "delivery_task",
            "changed",
            "extended",
            "note_failed",
            "retried",
            "repaired",
        )
    }
    times = [c["elapsed_us"] for c in costs]
    resources = {
        k: sum(c[k] for c in costs)
        for k in (*FIELDS, "requests", "call_us", "cells", "tool_runs", "tool_us", "elapsed_us")
    }
    resources["unknown"] = {k: sum(c["unknown"][k] for c in costs) for k in FIELDS}
    resources["median_us"] = median(times) if times else None
    resources["p95_us"] = sorted(times)[ceil(0.95 * len(times)) - 1] if times else None
    good = tally["accepted"]
    resources["per_delivery"] = {
        k: (
            sum(r["cost"][k] for r in rows if r["delivery_task"]) / good
            if good and not any(r["delivery_task"] and r["cost"]["unknown"].get(k) for r in rows)
            else None
        )
        for k in ("requests", "tokens", "elapsed_us")
    }
    issues = Counter()
    for r in rows:
        issues.update(r["issues"])
    result = dict(
        n=len(rows),
        **tally,
        cost=resources,
        issues=dict(issues),
        outcomes=dict(Counter(r["reason"] for r in rows)),
        note_rescued=sum(r["note_failed"] and r["accepted"] for r in rows),
    )
    b = [r for r in rows if r["panel"] == "b"]
    if b:
        survey = [r["observation"] for r in b]
        result["survey"] = {
            k: sum(x[k] for x in survey)
            for k in (
                "queries",
                "valid",
                "hits",
                "correct",
                "predicted",
                "unknown",
                "checked",
                "blocked",
                "first_valid",
                "first_hits",
                "first_queries",
                "first_predicted",
                "first_correct",
                "later_queries",
                "later_hits",
                "splits",
                "aligned",
                "comparable_actions",
                "distinct_valid",
            )
        }
        result["survey"].update(
            prefix_present=sum(r["prefix"] == "observed" for r in b),
            additional=sum(r["extra_probe"] for r in b),
            differentiating=sum(x["first_hits"] > 0 for x in survey),
            extra_discovery=sum(x["later_hits"] > 0 and not x["first_hits"] for x in survey),
            blocked_good=sum(r["accepted"] and r["observation"]["block"] for r in b),
            blocked_bad=sum(r["wrong"] and r["observation"]["block"] for r in b),
            bad_without_choice=sum(r["wrong"] and not r["delivery_task"] for r in b),
            good_after_hit=sum(r["accepted"] and bool(r["observation"]["first_hits"]) for r in b),
        )
    return result


def compare(rows, left, right, field="pass_task"):
    index = {(r["group"], r["arm"]): r for r in rows}
    pairs = [(r, index[r["group"], right]) for r in rows if r["arm"] == left]
    wins = losses = tied_ok = tied_bad = 0
    by = defaultdict(list)
    for a, b in pairs:
        check((a["model"], a["rep"], a["task"]) == (b["model"], b["rep"], b["task"]), "unpaired")
        delta = int(a[field]) - int(b[field])
        by[a["repo"]].append(delta)
        wins += delta == 1
        losses += delta == -1
        tied_ok += a[field] and b[field]
        tied_bad += not a[field] and not b[field]
    ratios = [Fraction(sum(x), len(x)) for x in by.values()]
    ref = abs(sum(ratios))
    extreme = sum(
        abs(sum(sign * d for sign, d in zip(s, ratios))) >= ref
        for s in product((-1, 1), repeat=len(by))
    )
    return dict(
        n=len(pairs),
        wins=wins,
        losses=losses,
        both=tied_ok,
        neither=tied_bad,
        net=wins - losses,
        equal_repo_mean=float(sum(ratios) / len(ratios)),
        flip=extreme / 2 ** len(by),
        by_repo={k: sum(x) for k, x in by.items()},
        omit={k: wins - losses - sum(x) for k, x in by.items()},
        model={
            m: sum(int(a[field]) - int(b[field]) for a, b in pairs if a["model"] == m)
            for m in MODELS
        },
        rep={
            str(t): sum(int(a[field]) - int(b[field]) for a, b in pairs if a["rep"] == t)
            for t in (1, 2)
        },
    )


def physical_cost(groups):
    return cost(
        list(flatten(groups).values()), [t for g in groups for p in paths(g) for t in p["tools"]]
    )


def stage_limit_audit(groups, schedule):
    table = defaultdict(list)
    for group, g in zip(groups, schedule, strict=True):
        for path in paths(group):
            for c in path["calls"]:
                table[(g["model"], c["phase"])].append(c)
    data = []
    for (m, stage), calls in sorted(table.items()):
        limits = [c for c in calls if c["issue"] == "length"]
        high = sum(c["reply"].get("output", -1) == c["reply"].get("reasoning") for c in limits)
        data.append(
            dict(
                model=m,
                stage=stage,
                n=len(calls),
                failures=dict(Counter(c["issue"] for c in calls if c["issue"])),
                all_reasoning=high,
                length=len(limits),
                cost=cost(calls, []),
            )
        )
    return data


def compute():
    s, archive, masked, grades = verified()
    extra, shadow = by_id(load(EXT)), by_id(load(SHADOW))
    check(len(extra) == 96 and len(shadow) == 72, "supplement size")
    suite = load(HERE / "extension" / "cases.json")
    for uid, x in extra.items():
        check(
            x["input"] == grades[uid]["input"]
            and x["suite"] == digest(suite[grades[uid]["task"]])
            and x["count"] == (len(suite[x["task"]]) if grades[uid]["op"] == "submit" else 0),
            "extra provenance",
        )
    for r in shadow_input(archive):
        i = r["id"]
        r["task"] = grades[i]["task"]
        diag = shadow[i]
        check(
            diag["binding"] == digest(r)
            and diag["version"] == grades[i]["version"]
            and digest({k: v for k, v in diag.items() if k != "audit_binding"})
            == diag["audit_binding"],
            "shadow provenance",
        )
    rows = split(archive["records"], s["groups"], grades, extra, shadow)
    shared = [g["shared"] for g in archive["records"] if g["shared"]]
    check(len(shared) == 24, "branching changed")
    physical = physical_cost(archive["records"])
    prefix = cost([c for p in shared for c in p["calls"]], [v for p in shared for v in p["tools"]])
    for k in ("requests", *FIELDS, "cells", "tool_runs", "tool_us", "call_us", "elapsed_us"):
        check(sum(r["cost"][k] for r in rows) == physical[k] + 2 * prefix[k], "shared cost " + k)
    report = dict(
        registered=digest(s),
        archive=digest(archive),
        grades=digest(load(CLOSED)),
        extensions=digest(load(EXT)),
        shadow=digest(load(SHADOW)),
        physical=physical,
        per_model={
            m: physical_cost(
                [a for g, a in zip(s["groups"], archive["records"], strict=True) if g["model"] == m]
            )
            for m in MODELS
        },
        phases=stage_limit_audit(archive["records"], s["groups"]),
        shared=prefix,
        wall_seconds=(
            datetime.fromisoformat(archive["ended"]) - datetime.fromisoformat(archive["started"])
        ).total_seconds(),
        panels={},
    )
    for panel, arms in ARMS.items():
        block = [r for r in rows if r["panel"] == panel]

        def totals(items):
            return {a: overview([r for r in items if r["arm"] == a]) for a in arms}

        p = dict(
            total=totals(block),
            tasks={
                k: totals([r for r in block if r["task"] == k])
                for k in sorted({r["task"] for r in block})
            },
            models={m: totals([r for r in block if r["model"] == m]) for m in MODELS},
            rounds={
                str(n): totals([r for r in block if r["rep"] == n])
                for n in sorted({r["rep"] for r in block})
            },
        )
        if panel != "k":
            pairs = ["RD", "FD", "PD", "PF", "PR", "FR"] if panel == "a" else ["SH", "SL", "HL"]
            p["paired"] = {pair: compare(block, *pair) for pair in pairs}
            p["sensitivity"] = {
                pair: compare(
                    [r for r in block if r["delivery_task"]],
                    *pair,
                    field="extended" if panel == "a" else "accepted",
                )
                for pair in pairs
            }
        if panel == "b":
            p["upstream"] = totals([r for r in block if r["task"] in ("b1", "b2", "b3")])
            p["constructed"] = totals([r for r in block if r["task"] in ("b4", "b5", "b6")])
            p["distinct_inputs"] = totals([r for r in block if r["first_distinct"] >= 2])
            p["empty_prefix"] = totals([r for r in block if r["prefix"] != "observed"])
            p["with_prefix"] = totals([r for r in block if r["prefix"] == "observed"])
            p["with_hit"] = totals([r for r in block if r["observation"]["first_hits"]])
            p["delivery"] = totals([r for r in block if r["delivery_task"]])
            first = [r for r in block if r["arm"] == "H"]
            check(len(first) == len(shared), "unique investigations")
            p["openings"] = dict(
                attempts=len(first),
                outcomes=dict(Counter(r["prefix"] for r in first)),
                quantities={
                    k: sum(r["observation"]["first_" + k] for r in first)
                    for k in ("valid", "hits", "predicted", "correct", "queries")
                },
                distinct_paths=sum(r["first_distinct"] >= 2 for r in first),
                hit_paths=sum(r["observation"]["first_hits"] > 0 for r in first),
                same_request=sum(
                    len({r["first_request"] for r in block if r["group"] == a["group"]}) == 1
                    and a["first_request"] is not None
                    for a in first
                ),
            )
        report["panels"][panel] = p
    report["rows"] = rows
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--create", action="store_true")
    report = compute()
    publish(ANALYSIS, report, parser.parse_args().create)
    print(report["physical"], "wall s", report["wall_seconds"])
    for panel, body in report["panels"].items():
        for arm, z in body["total"].items():
            print(
                panel,
                arm,
                z["pass_task"],
                "/",
                z["n"],
                "accepted",
                z["accepted"],
                "wrong",
                z["wrong"],
                "held",
                z["hold"],
                "cost",
                z["cost"]["requests"],
                z["cost"]["tokens"],
            )
