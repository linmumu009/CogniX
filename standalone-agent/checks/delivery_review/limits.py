"""Descriptive bounds. No imputed response is submitted, replayed or counted as delivered."""
from __future__ import annotations

from collections import Counter, defaultdict
from . import gates
from checks.engineering.ledger import check
from checks.responsibility.grading import costs, tally
from checks.green_review.compatibility import publish_or_check

FILE = gates.HERE / "limits.json"


def budget(rows):
    """Physical calls, including rejected initial proposals. Never duplicate the shared design."""
    by = defaultdict(list)
    for r in rows:
        for a in r["calls"]:
            by[a["arm"] + "." + a["purpose"]].append(a)
    result = {}
    for k, items in by.items():
        cut = [a for a in items if a["reply"].get("error") == "length"]
        result[k] = {"all": costs(items), "length": costs(cut)}
    return result


def payments(r, a):
    return [c for c in r["calls"] if c["arm"] == a or (a == "reading" and c["purpose"] == "design")]


def comparison(pairs, a):
    # A status belongs to the policy using that request, including its shared design,
    # never to a different arm on the same starting version.
    total = Counter()
    clipped = []
    possible = []
    for r, g in pairs:
        x = tally(r, g, a)
        faults = [c for c in payments(r, a) if c["reply"].get("error") == "length"]
        cut = bool(faults)
        if cut:
            clipped.append(r["trial"]["key"])
            if not x["clean"]:
                possible.append(r["trial"]["key"])
        total.update(
            n=1,
            clean=x["clean"],
            lost=x["lost"],
            upper_clean=int(cut or x["clean"]),
            lower_clean=int(not cut and x["clean"]),
            unavoidable_loss=int(not cut and x["lost"]),
            truncated_requests=len(faults),
            truncated_tokens=costs(faults)["total_tokens"],
        )
    check(total["upper_clean"] == total["clean"] + len(possible), "double-counted ceiling")
    return {**total, "affected": clipped, "potential": possible}


def green(pairs, a):
    """Marginal spend when a second review is bought only after all four fixed checks pass."""
    total = Counter()
    added = []
    lost = []
    for r, g in pairs:
        f = tally(r, g, "fixed")
        x = tally(r, g, a)
        if f["alert"]:
            continue
        check(
            r["arms"]["fixed"]["outcome"] == "keep"
            and not g["initial"]["fixed"]
            and f["clean"] == x["good"]
            and not f["requests"],
            "not an unchanged fixed pass",
        )
        key = r["trial"]["key"]
        if x["fixed"]:
            added.append(key)
        if x["lost"]:
            lost.append(key)
        recommendation = r["arms"]["reading"]["alert"]
        total.update(
            n=1,
            bad=x["bad"],
            good=x["good"],
            detected=x["detected"],
            repaired=x["fixed"],
            error_escape=int(x["escape"] and not g[a]["fixed"]),
            false=x["false"],
            lost=x["lost"],
            requests=x["requests"],
            tokens=x["total_tokens"],
            unknown=x["unknown"],
            cells=x["cells"],
            fixed_guard_holds=int(x["escape"] and bool(g[a]["fixed"])),
            paired_confirmation=x["sibling_fix"],
            design_also_proposed_change=int(recommendation and x["fixed"]),
        )
    return {**total, "net": len(added) - len(lost), "gained": added, "lost_keys": lost}


def summarize(pairs, rows):
    grouped = defaultdict(list)
    for r, g in pairs:
        grouped[r["trial"]["panel"]].append((r, g))
    check(len(pairs) == sum(bool(r["arms"]) for r in rows), "different samples")
    result = {"physical": budget(rows), "panels": {}}
    for p, cases in grouped.items():
        arms = sorted(cases[0][0]["arms"])
        result["panels"][p] = {
            "bounds": {a: comparison(cases, a) for a in arms},
            "passed_fixed": {a: green(cases, a) for a in arms if a not in ("fixed", "public")},
        }
    return result


def run(create=False):
    out = {
        k: summarize(gates.cohorts(later), ledger.records())
        for k, later, ledger in (("main", False, gates.primary), ("upstream", True, gates.sample))
    }
    publish_or_check(FILE, out, create)
    return out


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--create", action="store_true")
    run(p.parse_args().create)
