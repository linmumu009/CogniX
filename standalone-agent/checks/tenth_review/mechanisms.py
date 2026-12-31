"""Separate opportunities, behavioral divergence and outcomes on real paired paths."""
from __future__ import annotations
from collections import Counter, defaultdict
from .account import records
from .paired import entry, NAMES, MAIN


def requests(row):
    return [c["debit"]["request"] for s in row["stages"] for c in s["calls"]]


def log(row):
    return [[(a["plan"], a["status"], a["response"]) for a in s["actions"]] for s in row["stages"]]


def refresh_paths(full):
    # The refresh flag controls two paths. A cold recheck may leave latest empty,
    # in which case the controller logs "locate" even though refresh was required.
    paths = Counter()
    for s in full["stages"]:
        for i, d in enumerate(s["decisions"]):
            if d["why"] == "refresh":
                paths["changed_files"] += 1
            elif d["why"] == "locate" and i and s["actions"][i - 1]["status"] == "failed":
                paths["after_recheck"] += 1
    return dict(paths)


def used(full, other):
    arm = other["trial"]["arm"]
    if arm == "no-repair":
        return any(d["why"] == "no-repair" for s in other["stages"] for d in s["decisions"])
    if arm in ("no-review", "fixed"):
        return any(t["probes"] for s in full["stages"] for t in s["tests"])
    if arm == "no-compact":
        return any(
            c["kept"] != c["at"]
            or (
                full["trial"]["opening"]
                and c["at"] > 0
                and s["actions"][c["at"] - 1]["version"] != s["base"]
            )
            for s in full["stages"]
            for c in s["calls"]
        )
    if arm in ("minimal", "plain"):
        return True
    if arm == "no-refresh":
        return bool(refresh_paths(full))
    why = {
        "no-opening": "locate",
        "no-resume": "reconcile",
        "no-recheck": "revalidate",
    }
    return any(d["why"] == why[arm] for s in full["stages"] for d in s["decisions"])


def analyze():
    by_block = defaultdict(dict)
    outcomes = {}
    samples = defaultdict(lambda: defaultdict(list))
    for row in records():
        t = row["trial"]
        if t["arm"] not in NAMES[4:] and t["arm"] != MAIN:
            continue
        by_block[t["block"]][t["arm"]] = row
        outcomes[t["key"]] = entry(row)
        for i, s in enumerate(row["stages"]):
            for c in s["calls"]:
                if not c["shared"]:
                    samples[t["block"], i, c["debit"]["request"]][c["debit"]["turn"]].append(
                        c["reply"]
                    )
    answers = []
    for (_, _, sig), slots in samples.items():
        if len(slots) > 1:
            from discovery.record import digest

            replies = [
                digest(r["plan"]) if "plan" in r else r.get("error") or r.get("end")
                for rs in slots.values()
                for r in rs
            ]
            answers.append({"question": sig, "draws": len(replies), "answers": len(set(replies))})
    result = {}
    for arm in NAMES[4:]:
        effects = []
        for block, g in by_block.items():
            a, b = g[MAIN], g[arm]
            x, y = (outcomes[r["trial"]["key"]] for r in (a, b))
            overlap = Counter(requests(a)) & Counter(requests(b))
            loops = lambda row: [s["tests"] for s in row["stages"]]
            effects.append(
                dict(
                    block=block,
                    h=x["h"],
                    wave=x["wave"],
                    activated=used(a, b),
                    **({"read_paths": refresh_paths(a)} if arm == "no-refresh" else {}),
                    model=requests(a) != requests(b),
                    same_requests_different_turns=requests(a) != requests(b)
                    and any(
                        ca["debit"]["request"] in overlap
                        and ca["debit"]["request"] == cb["debit"]["request"]
                        and ca["debit"]["turn"] != cb["debit"]["turn"]
                        for sa, sb in zip(a["stages"], b["stages"])
                        for ca in sa["calls"]
                        for cb in sb["calls"]
                    ),
                    decisions=log(a) != log(b),
                    patch=a["delta"] != b["delta"],
                    ok=int(x["ok"]) - int(y["ok"]),
                    calls=x["calls"] - y["calls"],
                    tokens=x["total_tokens"] - y["total_tokens"],
                    cells=x["tests"] - y["tests"],
                    review_modes=[[e["mode"] for s in loops(r) for e in s] for r in (a, b)],
                )
            )

        def stats(rows):
            return {
                k: sum(v[k] for v in rows)
                for k in (
                    "activated",
                    "model",
                    "same_requests_different_turns",
                    "decisions",
                    "patch",
                    "ok",
                    "calls",
                    "tokens",
                    "cells",
                )
            } | dict(
                n=len(rows),
                wins=[v["block"] for v in rows if v["ok"] > 0],
                losses=[v["block"] for v in rows if v["ok"] < 0],
                inactive_differences=[
                    v["block"] for v in rows if not v["activated"] and (v["patch"] or v["model"])
                ],
            )

        result[arm] = dict(
            primary=stats([e for e in effects if e["wave"] < 3]),
            all=stats(effects),
            details=effects,
        )
    return dict(effects=result, duplicate_draws=answers)
