"""Diagnostics on the locked paths only. Never imported by model-facing code."""
from collections import Counter, defaultdict
from fractions import Fraction
from math import comb

from discovery.record import digest
from .analysis import available, policy, grouped
from .design import check
from .questions import sheet


def lossless(pairs):
    out = Counter()
    for p, q in pairs:
        check(p["group"] == q["group"], "crossed paths")
        if not p["exposed"]:
            continue
        if q["op"] != "submit":
            out["withheld"] += 1
            out["lost_points"] += p["draft_conflicts"]
        elif q["conflict"]:
            out["still"] += 1
        elif q["unknown"]:
            out["unknown"] += 1
        elif q["wrong"]:
            out["escaped"] += 1
        else:
            check(q["good"], "inconsistent delivery")
            out["good"] += 1
    return out


def views(groups, archive, tier):
    """Compare exact paid request hashes. Exclude paths without a review from view counts."""
    seen = Counter()
    for group in groups:
        p = group["P"]
        if not available(p, tier):
            continue
        sample = archive[p["group"]]
        keys = {
            r["arm"]: sample["calls"][r["call"]]["request"]
            for r in sample["rows"]
            if r["arm"] != "P"
        }
        seen["eligible"] += 1
        seen["unique"] += len(set(keys.values()))
        for pair in ("SK", "SA", "KA"):
            a, b = pair
            different = keys[a] != keys[b]
            check(different == (group[a]["shown"] != group[b]["shown"]), "unmatched views")
            if not different:
                for field in ("binding", "op", "why", "tokens", "good", "wrong", "ask"):
                    check(group[a][field] == group[b][field], "shared reply drift")
            seen[pair] += different
    return seen


def questions(blind, rows, judgments):
    qs = sheet(blind)
    check(set(qs) == set(judgments), "review coverage")
    index = {x["id"]: x for x in rows}
    answers = {}
    for r in blind:
        if r["op"] != "ask":
            continue
        k = digest(dict(task=r["task"], question=r["question"]))[:16]
        t = judgments[k]
        check(
            set(t) == {"topic", "facts", "note"}
            and type(t["topic"]) is bool
            and t["facts"] in ("true", "false", "uncertain", "none")
            and bool(t["note"]),
            "invalid interpretation",
        )
        m = index[r["id"]]
        summary = (m["panel"], r["task"], m["ask"], t["topic"], t["facts"])
        check(answers.setdefault(k, summary) == summary, "same question graded differently")
    return answers


def detection(n, misses, k):
    """P(at least one mismatch) for k different draws from one finite sensitivity bank."""
    check(0 <= misses <= n and 0 <= k <= n, "impossible draw")
    return 1 - Fraction(comb(n - misses, k), comb(n, k))


def coverage(groups, extra):
    """Retrospective expectations, not a new trial. No transports, no further model actions."""
    items = []
    for g in groups:
        p = g["P"]
        if p["panel"] != "n" or p["op"] != "submit" or p["need"] != "submit":
            continue
        row = extra["outcomes"][p["id"]]
        check(row["task"] == p["task"] and row["version"] == p["binding"], "wrong input bank")
        check(
            not row["errors"] and not row["unknown"] and p["comparable"] > 0,
            "unavailable draft observation",
        )
        estimates = {str(k): detection(row["n"], row["differences"], k) for k in (1, 3, 6)}
        estimates["matched"] = detection(row["n"], row["differences"], p["comparable"])
        items.append((p, row, estimates))
    counts = {}
    for name, fn in [
        ("wrong", lambda p: p["wrong"]),
        ("known", lambda p: p["wrong"] and p["exposed"]),
        ("missed", lambda p: p["wrong"] and not p["exposed"]),
        ("good", lambda p: p["good"]),
    ]:
        use = [(p, r, c) for p, r, c in items if fn(p)]
        odds = {k: sum(c[k] for p, r, c in use) for k in ("1", "3", "6", "matched")}
        counts[name] = dict(
            n=len(use),
            repos=len({p["repo"] for p, r, c in use}),
            inputs=sum(p["comparable"] for p, r, c in use),
            found=sum(p["exposed"] for p, r, c in use),
            any=sum(r["differences"] > 0 for p, r, c in use),
            **odds
        )
    return counts


def budget_pairs(groups):
    """Full cross within project, model and round. Match initial paths, not their revisions."""
    index = defaultdict(dict)
    for g in groups:
        p = g["P"]
        if p["panel"] != "n":
            continue
        fields = (p["model"], p["task"], p["rep"])
        check(p["mode"] not in index[fields], "duplicate condition")
        index[fields][p["mode"]] = p
    pairs = Counter()
    for key, pair in index.items():
        check(pair.keys() == {"default", "none"}, "incomplete contrast")
        x, y = pair["default"], pair["none"]
        check(x["need"] == y["need"], "changed assignment")
        for r in ("good", "wrong", "ask", "success"):
            pairs[r, int(x[r]), int(y[r])] += 1
        if x["why"] == "length":
            pairs["length", next(k for k in ("wrong", "good", "ask", "held") if y[k])] += 1
    return pairs


def triggered_gate(groups, tier, arm, trigger=None):
    """Replay two decisions in sequence, then check the actual final on all authorized points."""
    counts = Counter()
    for group in groups:
        p = group["P"]
        x = p if arm == "P" else policy(group, arm, tier, trigger or arm)
        counts["reviewed"] += x["reviewed"]
        counts["good"] += x["good"]
        counts["wrong"] += x["wrong"]
        counts["caught"] += x["conflict"] and x["wrong"]
        counts["false_stop"] += x["conflict"] and x["good"]
        counts["unspecified"] += x["wrong"] and x["need"] == "ask"
        counts["got_through"] += x["wrong"] and not x["conflict"]
        counts["newly_through"] += x["wrong"] and not x["conflict"] and p["conflict"]
        counts["newly_good"] += x["good"] and not x["conflict"] and p["conflict"]
        counts["measure"] += p["comparable"] if p["draft"] else 0
        if x["op"] == "submit" and x["binding"] != p["binding"]:
            counts["measure"] += p["comparable"]
        counts["unresolved_points"] += x["unknown"]
        counts["only_unresolved"] += bool(x["unknown"] and not x["conflict"])
    return counts
