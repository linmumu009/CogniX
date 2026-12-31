"""Rebuild mutually exclusive delivery counts from decisions, preserving sealed summaries."""

from collections import Counter, defaultdict
from checks.engineering.ledger import check


def totals(entries):
    counts = Counter()
    for item in entries:
        outcome = item["outcome"] if "outcome" in item else item["state"]
        action = item["action"]
        check(
            outcome in ("good", "miss", "hold") and action in ("keep", "replace", "hold"),
            "unexpected result",
        )
        check((outcome == "hold") == (action == "hold"), "inconsistent hold")
        check(
            item["outside"] in (("hold",) if action == "hold" else ("good", "miss")),
            "inconsistent independent score",
        )
        counts.update({k: v for k, v in item.items() if type(v) == int})
        counts.update(("green", outcome, "outside_" + item["outside"]))
        if action != "hold":
            counts[action] += 1
    for keys in (
        ("good", "miss", "hold"),
        ("keep", "replace", "hold"),
        ("outside_good", "outside_miss", "outside_hold"),
    ):
        check(sum(counts[k] for k in keys) == counts["green"], "non-exclusive outcomes")
    return counts


def rebuild(records, details, sealed, *, supplement=False):
    from checks.premises import downstream

    cohorts = defaultdict(lambda: defaultdict(list))
    for r in records:
        t = r["trial"]
        detail = details[t["key"]]
        if not detail or detail.get("screened"):
            check(not r["paths"], "missing score")
            continue
        groups = ["all", "live" if t["origin"] == "live" else "controlled"]
        if not supplement:
            groups.append(
                t["origin"]
                if t["origin"] != "live"
                else ("live-core" if t["task"] in downstream.PAIRS else "live-extra")
            )
        for name in groups:
            for arm, entry in detail["arms" if supplement else "paths"].items():
                cohorts[name][arm].append(entry)

    check(set(cohorts) == set(sealed), "missing group")
    table = {}
    for k, group in cohorts.items():
        check(set(group) == set(sealed[k]), "missing arm")
        table[k] = {}
        for name, entries in group.items():
            value = totals(entries)
            original = value.copy()
            # The historical archives add action and outcome to the same Counter.
            if value["hold"]:
                original["hold"] += value["hold"]
            check(dict(original) == sealed[k][name], "unexpected difference from archived tally")
            table[k][name] = value
    return table
