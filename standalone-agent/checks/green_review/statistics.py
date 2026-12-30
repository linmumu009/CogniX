"""Paired differences, sensitivity and the predeclared signal. No trial is an iid voter."""

from __future__ import annotations

from collections import Counter, defaultdict
from math import ceil

from checks.engineering.ledger import check
from checks.responsibility.grading import paired_signs
from engineering.runner import Data
from responsibility.agent import ARMS

from .outcomes import POLICIES, total


def grouped(data: list[Data], key) -> dict[str, list[Data]]:
    out = defaultdict(list)
    for r in data:
        out[str(key(r))].append(r)
    return dict(out)


def quantiles(values: list[int]) -> Data:
    seq = sorted(values)
    return {str(k): seq[ceil(k * len(seq) / 100) - 1] for k in (50, 90, 100)} if seq else {}


def results(data: list[Data]) -> Data:
    return {a: total(r["arms"][a] for r in data) for a in POLICIES}


def quality(data: list[Data]) -> Data:
    return {
        a: {k: s[k] for k in ("clean", "detected", "false", "held", "escape", "total_tokens")}
        for a, s in results(data).items()
    }


def pair(data: list[Data], other: str) -> Data:
    signs = paired_signs(data, other)
    joint = Counter()
    for t in data:
        a, b = t["arms"]["discover"], t["arms"][other]
        joint[
            "both"
            if a["clean"] and b["clean"]
            else "discover_only"
            if a["clean"]
            else "other_only"
            if b["clean"]
            else "neither"
        ] += 1
    check(signs["delta"] == joint["discover_only"] - joint["other_only"], "paired score drift")
    winners = Counter(
        "positive" if d > 0 else "negative" if d < 0 else "tie" for d in signs["by_task"].values()
    )
    return {
        **signs,
        "joint": {k: joint[k] for k in ("both", "discover_only", "other_only", "neither")},
        "tasks": {k: winners[k] for k in ("positive", "negative", "tie")},
    }


def paired_subset(data: list[Data]) -> Data:
    if not data:
        return {"n": 0}
    out = results(data)
    for p, m in out.items():
        check(m["n"] == m["clean"] + m["escape"] + m["held"], "lost final decision " + p)
        check(m["clean"] == m["good"] + m["fixed"] - m["lost"], "net gain drift " + p)
        check(m["alert"] == m["detected"] + m["false"], "missing alert " + p)
        check(m["lost"] == m["held_good"] + m["damaged"], "unpriced hold " + p)
    waves = grouped(data, lambda r: r["wave"])
    projects = grouped(data, lambda r: r["project"])
    tasks = grouped(data, lambda r: r["name"])
    diffs = {a: pair(data, a) for a in ("fixed", "public", "reading", "fixed_first")}
    leave = {k: paired_signs([r for r in data if r["name"] != k], "fixed") for k in tasks}
    return {
        "n": len(data),
        "revisions": len({r["start_revision"] for r in data}),
        "totals": out,
        "comparison": diffs,
        "drop_task": {k: {j: v[j] for j in ("delta", "two_sided")} for k, v in leave.items()},
        "waves": {k: quality(rs) for k, rs in waves.items()},
        "projects": {k: quality(rs) for k, rs in projects.items()},
        "quantiles": {
            a: {
                k: quantiles([t["arms"][a][k] for t in data])
                for k in ("requests", "total_tokens", "elapsed_us", "checks", "cells")
            }
            for a in ARMS
        },
    }


def gate(main: Data) -> Data:
    check(
        main["n"] == 96
        and set(main["waves"]) == {"1", "2", "3"}
        and len(main["comparison"]["fixed"]["by_task"]) == 16,
        "wrong primary",
    )
    s = main["totals"]["discover"]
    check(s["good"] == s["bad"] == 48, "unbalanced comparison")

    def diff(unit):
        return unit["discover"]["clean"] - unit["fixed"]["clean"]

    gains = {k: diff(v) for k, v in main["projects"].items()}
    waves = {k: diff(v) for k, v in main["waves"].items()}
    p = main["comparison"]["fixed"]["two_sided"]
    rules = {
        "wave_gain": min(waves.values()) > 0,
        "multi_project": sum(d > 0 for d in gains.values()) >= 2,
        "by_task": p <= 0.05,
        "no_loss": s["lost"] == 0,
        "false_alarms": s["false"] <= 2,
        "requests": s["requests"] <= 2 * s["n"],
        "known_tokens": s["total_tokens"] <= 7000 * s["n"],
        "reported": s["unknown"] == 0,
    }
    return {"positive": all(rules.values()), "rules": rules, "waves": waves, "projects": gains}


def repeatability(data: list[Data]) -> Data:
    targets = []
    for rev, rs in grouped(data, lambda r: r["start_revision"]).items():
        if len(rs) < 2:
            continue
        work = {
            c["debit"]["request"] for x in rs for c in x["row"]["calls"] if c["purpose"] == "design"
        }
        check(len(work) == 1, "not a matched prompt")
        arm = [x["arms"]["discover"] for x in rs]
        targets.append(
            {
                "task": rs[0]["name"],
                "revision": rev,
                "request": next(iter(work)),
                "n": len(rs),
                "bad": arm[0]["bad"],
                "alert": sum(x["alert"] for x in arm),
                "clean": sum(x["clean"] for x in arm),
                "recommend": sum(x["arms"]["reading"]["alert"] for x in rs),
                "fixed": sum(x["arms"]["fixed"]["clean"] for x in rs),
            }
        )
    return {
        "repeated": len(targets),
        "unstable": {
            k: sum(0 < x[k] < x["n"] for x in targets)
            for k in ("recommend", "alert", "clean", "fixed")
        },
        "on_bad": dict(Counter(t["alert"] for t in targets if t["bad"])),
        "on_good": dict(Counter(t["alert"] for t in targets if not t["bad"])),
        "copies": targets,
    }


def prevalence(data: list[Data]) -> Data:
    """Vary only the mix. Both conditional rates are finite-sample descriptions."""
    use = results(data)
    check(use["public"]["good"] and use["public"]["bad"], "missing conditional group")
    out = {}
    for a, m in use.items():
        pos = total(r["arms"][a] for r in data if r["arms"][a]["bad"])
        neg = total(r["arms"][a] for r in data if r["arms"][a]["good"])
        out[a] = {}
        for per_mille in (1, 10, 50, 100, 250, 500):

            def mix(k):
                return per_mille * pos[k] / pos["n"] + (1000 - per_mille) * neg[k] / neg["n"]

            out[a][str(per_mille)] = {
                k: round(mix(k), 6)
                for k in (
                    "clean",
                    "detected",
                    "false",
                    "held",
                    "lost",
                    "requests",
                    "unknown",
                    "total_tokens",
                )
            }
            p = out[a][str(per_mille)]
            p["precision"] = (
                round(p["detected"] / (p["false"] + p["detected"]), 6)
                if p["false"] + p["detected"]
                else None
            )
    for scenarios in out.values():
        for rate, x in scenarios.items():
            base = out["fixed"][rate]
            gain = x["clean"] - base["clean"]
            x["vs_fixed"] = round(gain, 6)
            x["tokens_per_gain"] = (
                round((x["total_tokens"] - base["total_tokens"]) / gain)
                if gain > 0 and not (x["unknown"] or base["unknown"])
                else None
            )
    return out
