"""Post-score decomposition by randomized group. No model calls and no rescoring here."""
from collections import Counter, defaultdict
from itertools import product
from statistics import median

from discovery.record import digest, load, save
from .campaign import locked, accounts, calibrate, GATE, RECORDS
from .design import BATCH, HERE, MODELS, check
from .evidence import investigation
from .run import anonymous
from .score import SCORES, LOCK, binding

REPOS = {
    **{k: v["repo"] for k, v in load(HERE / "work/sources.json").items()},
    "b1": "decamelize",
    "b2": "hex-rgb",
    "b3": "is-fullwidth-code-point",
    "b4": "is-whitespace-character",
    "b5": "is-whitespace-character",
    "b6": "longest",
    "h4": "is-number",
    "h5": "is-number",
    "h6": "pretty-bytes",
}
BY_MODEL = {MODELS[0]: "Q", MODELS[1]: "D"}
REASONED = ("input", "output", "tokens", "cached", "reasoning", "ms")
PROBE_FIELDS = """has_opening open_all open_some open_readable open_error open_diagnostic first_legal
first_read eligible advised retry retry_valid retry_new restored changed_only retry_signal
retry_conflict same_signal explore real_read split signal conflict first_signal only_late_error
false null empty points legal measured executed invalid_false diagnostics unique_valid""".split()
MAIN_FIELDS = """solved good ask wrong wrong_edit held bad_question deferred not_submitted changed
action proposed public_fail repaired repaired_good fixed_after_public truncated last_length
no_output only_reasoning available remaining no_usage""".split()


def units(calls):
    replies = [c["reply"] for c in calls]
    counts = {"requests": len(calls), "us": sum(c["us"] for c in calls)}
    for k in REASONED:
        counts[k] = sum(r[k] for r in replies if k in r)
        counts[k + "_missing"] = sum(k not in r for r in replies)
    counts["other"] = sum(r["output"] - r["reasoning"] for r in replies if "reasoning" in r)
    counts["off_drift"] = sum(
        c["effort"] == "none"
        and (
            c["reply"].get("reasoning", 0) > 0
            or c["reply"].get("items", 0) > 0
            or c["reply"].get("echo", "none") != "none"
        )
        for c in calls
    )
    counts["off_direct"] = sum(
        c["effort"] == "none" and c["reply"].get("reasoning") == 0 and not c["reply"].get("items")
        for c in calls
    )
    return counts


def describe(g, rec, row, score):
    task = g["task"]
    calls = [rec["calls"][j] for j in row["calls"]]
    check(
        score["op"] == row["op"] and score["id"] == row["id"] and score["task"] == task,
        "wrong endpoint",
    )
    c0 = calls[0] if calls else {}
    end = calls[-1] if calls else {}
    report = end.get("reply", {})
    checks = [e for e in row["events"] if e["kind"] == "check"]
    repaired = bool(
        checks
        and checks[0]["fixable"]
        and len(calls) > 1
        and calls[-1]["phase"] == "decision"
        and calls[-2]["reply"].get("data", {}).get("action") in ("submit", "keep")
    )
    good = bool(score["pass"] and score["op"] == "submit")
    correct_ask = bool(score["pass"] and score["op"] == "ask")
    usage = units(calls)
    check(score["pass"] == (good or correct_ask), "unclassified")
    action = c0.get("reply", {}).get("data", {}).get("action", "") if not c0.get("issue") else ""
    return dict(
        id=row["id"],
        group=g["id"],
        task=task,
        panel=task[0],
        repo=REPOS[task],
        arm=row["arm"],
        model=BY_MODEL[g["model"]],
        rep=g["rep"],
        origin=g["opening"],
        op=row["op"],
        why=row["reason"],
        need=score["expected"],
        solved=score["pass"],
        good=good,
        ask=correct_ask,
        wrong=score["wrong"],
        wrong_edit=score["wrong_edit"],
        bad_question=bool(score["op"] == "ask" and not score["pass"]),
        held=bool(score["held"]),
        deferred=score["op"] == "defer",
        not_submitted=score["op"] != "submit",
        changed=score["changed"],
        action=bool(c0 and not c0["issue"]),
        proposed=action in ("keep", "submit"),
        public_fail=bool(checks and checks[0]["fixable"]),
        repaired=repaired,
        repaired_good=bool(repaired and good),
        fixed_after_public=bool(repaired and row["op"] == "submit"),
        truncated=any(c["issue"] == "length" for c in calls),
        last_length=end.get("issue") == "length",
        no_output=bool(c0 and c0["issue"]),
        only_reasoning=bool(report.get("output") and report.get("reasoning") == report["output"]),
        remaining=row["remaining"] if not usage["output_missing"] else None,
        available=bool(row["remaining"] and row["op"] != "submit" and not usage["output_missing"]),
        no_usage=bool(usage["output_missing"]),
        first_cap=c0.get("limit"),
        first_issue=c0.get("issue"),
        first_output=c0.get("reply", {}).get("output"),
        first_reason=c0.get("reply", {}).get("reasoning"),
        issues=[c["issue"] for c in calls if c["issue"]],
        tool_us=sum(e["us"] for e in row["tools"]),
        tool_cells=sum(e["cells"] for e in row["tools"]),
        usage=usage,
        effort=c0.get("effort"),
        **investigation(row, g, calls),
    )


def rate(total, den):
    return round(total / den, 3) if den else None


def summarize(rows):
    n = len(rows)
    fields = MAIN_FIELDS + (PROBE_FIELDS if any(x["panel"] != "a" for x in rows) else [])
    counts = {k: sum(x.get(k) or 0 for x in rows) for k in fields}
    counts.update(
        n=n,
        can_deliver=sum(x["need"] == "submit" for x in rows),
        tool_us=sum(x["tool_us"] for x in rows),
        tool_cells=sum(x["tool_cells"] for x in rows),
    )
    for cond in ("eligible", "retry_valid", "restored", "retry_signal", "signal", "real_read"):
        subset = [x for x in rows if x.get(cond)]
        for k in ("good", "ask", "wrong", "held", "solved"):
            counts[cond + "_" + k] = sum(x[k] for x in subset)
    usage = {k: sum(x["usage"][k] for x in rows) for k in units([])}
    counts["usage"] = usage
    counts["median_ms"] = (
        median(times)
        if (times := [x["usage"]["ms"] for x in rows if not x["usage"]["ms_missing"]])
        else None
    )
    for key in ("tokens", "requests", "ms"):
        selected = [x["usage"] for x in rows if x["need"] == "submit"]
        known = not any(x.get(key + "_missing") for x in selected)
        counts[key + "_per_good"] = (
            rate(sum(x[key] for x in selected), counts["good"]) if known else None
        )
    return counts


def signed(deltas):
    """Exact descriptive random-sign reference, at repository resolution."""
    ds = [d for d in deltas.values() if d]
    observed = sum(ds)
    tail = sum(
        abs(sum(s * v for s, v in zip(signs, ds))) >= abs(observed)
        for signs in product((-1, 1), repeat=len(ds))
    )
    return dict(
        net=observed,
        repo=dict(sorted(deltas.items())),
        nonzero=len(ds),
        p=tail / (2 ** len(ds)),
        omit={k: observed - v for k, v in sorted(deltas.items())},
    )


def pair(rows, base, trial):
    groups = defaultdict(dict)
    for row in rows:
        groups[row["group"]][row["arm"]] = row
    pairs = [(r[base], r[trial]) for r in groups.values() if base in r and trial in r]
    if not pairs:
        return {}
    fields = ["good", "wrong", "solved", "held", "last_length"]
    fields += (
        ["proposed", "public_fail"]
        if base[0] in "DL"
        else ["real_read", "signal", "open_all", "retry_valid", "restored", "retry_signal", "ask"]
    )

    def metric(key):
        d = defaultdict(int)
        wins = losses = 0
        for a, b in pairs:
            diff = int(b[key]) - int(a[key])
            d[a["repo"]] += diff
            wins += int(diff > 0)
            losses += int(diff < 0)
        return dict(**signed(d), plus=wins, minus=losses, same=len(pairs) - wins - losses)

    return dict(base=base, trial=trial, n=len(pairs), **{k: metric(k) for k in fields})


def comparisons(rows):
    output = {}
    for panel, c in [
        ("a", [("DF", "DR"), ("LF", "LR"), ("DF", "LF"), ("DR", "LR")]),
        ("b", [("U", "E"), ("E", "S"), ("U", "S")]),
        ("h", [("U", "E")]),
    ]:
        result = {}
        for label in ["all", "Q", "D", "1", "2", "Q1", "Q2", "D1", "D2"]:
            r = [
                x
                for x in rows
                if x["panel"] == panel
                and label in ("all", x["model"], str(x["rep"]), x["model"] + str(x["rep"]))
            ]
            result[label] = dict(
                arms={
                    k: summarize([x for x in r if x["arm"] == k])
                    for k in sorted({x["arm"] for x in r})
                },
                pairs={a + "-" + b: pair(r, a, b) for a, b in c},
            )
        output[panel] = result
    return output


def inputs():
    s = locked()
    archive = load(RECORDS)
    r = archive["records"]
    groups = s["groups"]
    check(digest(s) == archive["seal"] and len(accounts(groups, r)) == archive["charged"], "budget")
    check(load(GATE) == dict(seal=archive["seal"], **calibrate(groups, r)), "gate")
    endpoints = anonymous(groups[16:], r[16:])
    grades = load(SCORES)
    check(binding(endpoints, grades) == load(LOCK), "scores not bound")
    return groups, r, grades


def build():
    groups, records, grades = inputs()
    idx = {v["id"]: v for v in grades}
    rows = []
    expense = defaultdict(list)
    for g, r in zip(groups, records, strict=True):
        expense[g["task"][0]].extend(r["calls"])
        if g["rep"]:
            for row in r["rows"]:
                rows.append(describe(g, r, row, idx.pop(row["id"])))
    check(not idx, "missing endpoint")
    physical = {
        p: dict(units(items), issues=dict(Counter(c["issue"] for c in items if c["issue"])))
        for p, items in expense.items()
    }
    physical["all"] = units([c for rec in records for c in rec["calls"]])
    return dict(records=digest(records), scores=digest(grades), rows=rows, physical=physical)


if __name__ == "__main__":
    a = build()
    save(BATCH / "analysis.json", a)
    print("physical", a["physical"])
    for p, x in comparisons(a["rows"]).items():
        print(
            p,
            [
                (k, *[v[j] for j in ("n", "good", "ask", "wrong", "held")])
                for k, v in x["all"]["arms"].items()
            ],
        )
