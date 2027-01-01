"""Measure where the calls went, and how often the controller actually had a decision to make."""
from __future__ import annotations
from collections import Counter, defaultdict
from statistics import median
from checks.tenth.sources import tree, catalog
from checks.tenth.tickets import steps
from integrated_agent.navigation import Index
from .account import records, cost
from .paired import entry, NAMES


def operations(row):
    for i, s in enumerate(row["stages"]):
        for c in s["calls"]:
            plan = c["reply"].get("plan", {})
            op = plan.get("op")
            kind = "other"
            if op in ("search", "read"):
                kind = "source"
            elif op == "apply":
                kind = "patch"
            elif op in ("retry", "status", "verify"):
                kind = "state"
            elif not op:
                kind = "end"
            yield i, kind, c


def account_group(rows, table):
    op = defaultdict(list)
    first = Counter()
    read_after_local = []
    completion = Counter()
    for row in rows:
        for i, kind, c in operations(row):
            op[kind].append(c)
        for s in row["stages"]:
            if s["calls"]:
                code = s["calls"][0]["reply"].get("plan", {}).get("op", "end")
                first[code] += 1
                if any(d["why"] == "locate" for d in s["decisions"]):
                    read_after_local.append(code in ("read", "search"))
            if s["error"]:
                completion[s["error"]] += 1
    targets = [r for r in rows if table[r["trial"]["key"]]["all_stages"]]
    finals = [r for r in rows if table[r["trial"]["key"]]["ok"]]
    aliases = [table[r["trial"]["key"]] for r in rows]
    return dict(
        n=len(rows),
        ended=dict(completion),
        first=dict(first),
        locate_followed_by_call=len(read_after_local),
        more_source_after_locate=sum(read_after_local),
        actions={k: cost(v) for k, v in sorted(op.items())},
        all_stages_by_limit={
            str(m): sum(all(len(s["calls"]) <= m for s in r["stages"]) for r in targets)
            for m in range(1, 7)
        },
        finals_by_total={
            str(m): sum(sum(len(s["calls"]) for s in r["stages"]) <= m for r in finals)
            for m in range(1, 13)
        },
        cut_planned=sum(bool(v["cut"][1]) for v in aliases),
        cut_triggered=sum(bool(v["faults"]) for v in aliases),
        pending=sum(v["pending"] for v in aliases),
        system_chars=sum(v["system_chars"] for v in aliases),
        median_stage_calls=median(len(s["calls"]) for r in rows for s in r["stages"]),
        raw_ops=dict(sum((Counter(v["ops"]) for v in aliases), Counter())),
    )


def initial_repeats(rows):
    # A matched starting condition may still have a different system preamble.
    start = {(t["h"], t["opening"], t["arm"]): r for r in rows if (t := r["trial"])["wave"] < 3}
    result = {}
    for r in rows:
        t = r["trial"]
        if t["wave"] != 3:
            continue
        original = start[t["h"], t["opening"], t["arm"]]
        first = [x["stages"][0]["calls"][0] for x in (original, r)]
        a, b = first
        result[t["key"]] = dict(
            source=original["trial"]["key"],
            same_work=a["debit"]["work"] == b["debit"]["work"],
            same_context=a["debit"]["context"] == b["debit"]["context"],
            identical_question=a["debit"]["request"] == b["debit"]["request"],
            same_first_proposal="plan" in a["reply"]
            and a["reply"]["plan"] == b["reply"].get("plan"),
            identical_copy=original["delta"] == r["delta"],
        )
    return result


def report():
    rows = records()
    table = {r["trial"]["key"]: entry(r) for r in rows}
    out = {}
    for name, condition in {
        "primary": lambda r: r["trial"]["wave"] < 3,
        "common": lambda r: r["trial"]["wave"] < 3 and r["trial"]["opening"],
        "cold": lambda r: r["trial"]["wave"] < 3 and not r["trial"]["opening"],
        "all": lambda _: True,
    }.items():
        out[name] = {
            arm: account_group(
                [r for r in rows if r["trial"]["arm"] == arm and condition(r)], table
            )
            for arm in NAMES
        }
    tasks = {}
    for h, r in catalog()[0].items():
        files = tree(h)
        first = Index(files, steps(h)[0].text)
        target = [p for p in r["delta"] if p in files]
        tasks[h] = dict(
            total=len(files),
            chars=sum(map(len, files.values())),
            ranked=first.order[:3],
            upstream=target,
            any=bool(set(target) & set(first.order[:3])),
            all=set(target) <= set(first.order[:3]),
        )
    out["initial_windows"] = tasks
    out["repeated_starts"] = initial_repeats(rows)
    return out
