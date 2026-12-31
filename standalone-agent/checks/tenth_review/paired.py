"""Descriptive paired effects. Equal task weights in waves 1+2, separate repeatability checks."""
from __future__ import annotations
from collections import Counter
from statistics import median
from checks.engineering.ledger import check
from checks.tenth.design import CLIENTS, ARMS
from checks.tenth.sources import catalog
from .account import records, usage
from .grading import outcome


MAIN = CLIENTS[0]
NAMES = (*CLIENTS, *ARMS)
METRICS = (
    "ok",
    "delivered",
    "escaped",
    "unsubmitted",
    "good_copy",
    "upstream",
    "reserve",
    "all_stages",
    "calls",
    "input_tokens",
    "output_tokens",
    "total_tokens",
    "unmetered",
    "tools",
    "tests",
    "paid",
    "wall_us",
    "model_us",
)


def entry(row):
    t = row["trial"]
    ops = Counter(a["plan"].get("op", "invalid") for s in row["stages"] for a in s["actions"])
    choices = Counter(c["why"] for s in row["stages"] for c in s["decisions"])
    statuses = Counter(e["observed"] for e in row["io"] if "observed" in e)
    cuts = [e["cut"] for e in row["io"] if e.get("cut")]
    events = [v for s in row["stages"] for v in s["tests"]]
    return {
        **t,
        **outcome(row),
        **usage(row),
        "project": catalog()[0][t["h"]]["project"],
        "ops": dict(ops),
        "choices": dict(choices),
        "attempted_writes": sum("intent" in e for e in row["io"]),
        "faults": cuts,
        "partial": statuses["partial"],
        "pending": row["pending"],
        "probes": sum(len(e["probes"]) for e in events),
        "veto": sum(any(c["confirmed"] for c in e["confirmation"]) for e in events),
        "trimmed": sum(c["at"] - c["kept"] for s in row["stages"] for c in s["calls"]),
        "system_chars": sum(c["debit"]["chars"] for s in row["stages"] for c in s["calls"]),
        "terminal": row["stages"][-1]["error"],
        "files": sorted(row["delta"]),
    }


def summary(rows):
    n = len(rows)
    if not n:
        return {"n": 0}
    out = {
        k: sum(v[k] for v in rows)
        for k in (*METRICS, "partial", "pending", "probes", "veto", "trimmed", "system_chars")
    }
    out.update(
        n=n,
        median_calls=median(r["calls"] for r in rows),
        median_wall_us=median(r["wall_us"] for r in rows),
        interrupted=sum(bool(r["faults"]) for r in rows),
        errors=dict(Counter(r["terminal"] for r in rows if r["terminal"])),
    )
    return out


def symmetric_tail(values):
    # Flip whole task totals together, conditional on magnitudes. Descriptive only.
    nz = [v for v in values if v]
    observed = abs(sum(nz))
    if not observed:
        return 1.0
    freq = Counter({0: 1})
    for v in nz:
        nxt = Counter()
        for a, mass in freq.items():
            nxt[a + v] += mass
            nxt[a - v] += mass
        freq = nxt
    return sum(w for k, w in freq.items() if abs(k) >= observed) / (1 << len(nz))


def paired(rows, arm, reference=MAIN):
    table = {(r["block"], r["arm"]): r for r in rows}
    keys = sorted({r["block"] for r in rows})
    pairs = [(table[b, reference], table[b, arm]) for b in keys]
    check(all(x["h"] == y["h"] and x["opening"] == y["opening"] for x, y in pairs), "not paired")
    out = dict(
        reference=reference,
        other=arm,
        n=len(keys),
        wins=[x["block"] for x, y in pairs if x["ok"] and not y["ok"]],
        losses=[x["block"] for x, y in pairs if y["ok"] and not x["ok"]],
        both=sum(x["ok"] and y["ok"] for x, y in pairs),
        neither=sum(not x["ok"] and not y["ok"] for x, y in pairs),
    )
    for metric in ("ok", "calls", "total_tokens", "escaped", "tools", "tests", "wall_us"):
        deltas = [int(x[metric]) - int(y[metric]) for x, y in pairs]
        tasks = Counter()
        projects = Counter()
        for (x, _), v in zip(pairs, deltas, strict=True):
            tasks[x["h"]] += v
            projects[x["project"]] += v
        out[metric] = dict(
            delta=sum(deltas),
            fewer=sum(v < 0 for v in deltas),
            more=sum(v > 0 for v in deltas),
            tasks=dict(tasks),
            projects=dict(projects),
            drop_project={k: sum(deltas) - v for k, v in projects.items()},
        )
        if metric in ("ok", "calls"):
            out[metric]["sign_tail"] = symmetric_tail(tasks.values())
    return out


def repeat(rows):
    original = {(r["h"], r["opening"], r["arm"]): r for r in rows if r["wave"] != 3}
    matched = [(original[y["h"], y["opening"], y["arm"]], y) for y in rows if y["wave"] == 3]
    return dict(
        n=len(matched),
        both=[y["block"] for x, y in matched if x["ok"] and y["ok"]],
        improved=[y["block"] for x, y in matched if not x["ok"] and y["ok"]],
        declined=[y["block"] for x, y in matched if x["ok"] and not y["ok"]],
        neither=[y["block"] for x, y in matched if not x["ok"] and not y["ok"]],
        same_calls=sum(x["calls"] == y["calls"] for x, y in matched),
        original=summary([x for x, _ in matched]),
        again=summary([y for _, y in matched]),
    )


def analyze():
    rows = list(map(entry, records()))
    groups = {
        "primary": lambda v: v["wave"] != 3,
        "all": lambda v: True,
        "cold": lambda v: v["wave"] != 3 and not v["opening"],
        "common": lambda v: v["wave"] != 3 and v["opening"],
        "fault": lambda v: v["wave"] != 3 and bool(v["cut"][1]),
        "quiet": lambda v: v["wave"] != 3 and not v["cut"][1],
        "repeat": lambda v: v["wave"] == 3,
    }
    report = {}
    for group, keep in groups.items():
        batch = [x for x in rows if keep(x)]
        report[group] = {
            "totals": {k: summary([v for v in batch if v["arm"] == k]) for k in NAMES},
            "paired": {k: paired(batch, k) for k in NAMES if k != MAIN},
            "minimal": {k: paired(batch, k, "minimal") for k in (*CLIENTS, "plain")},
        }
    report["repeats"] = {k: repeat([v for v in rows if v["arm"] == k]) for k in NAMES}
    return report
