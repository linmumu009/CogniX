"""Attribute a change in disposition to facts, authority, search, or repair, after sealing.

Use task pairs for the primary contrasts and report duplicate starting bytes separately.
The controller never imports this module. In particular we never send back held-out results.
"""
from __future__ import annotations
from collections import Counter, defaultdict

from checks.duty import campaign, grading, ledger, summary
from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from decision_agent.model import parse_json
from discovery.record import digest
from .order import HERE

FILE = HERE / "impact.json"
PATHS = (
    "public",
    "vote",
    "repeat",
    "red",
    "direct",
    "follow",
    "fixed",
    "select",
    "local",
    "sweep",
    "local_guided",
    "follow_guided",
    "sweep_guided",
)


def evidence(r):
    data = r["decisions"]
    primary = data["direct"]
    claims = primary["claims"]
    bins = Counter()
    for c in claims:
        different = c["different"]
        repeat = c.get("reproduced", False)
        reach = c.get("status") == "required"
        check(reach == ("breach" in c), "wrong forecast audit")
        if different and not repeat:
            bins["unstable"] += 1
        elif different:
            if not reach:
                bins["advisory_difference"] += 1
            elif c["breach"]:
                bins["supported_difference"] += 1
                if digest(c["expected"]) != digest(c["required"]):
                    bins["right_alert_wrong_target"] += 1
            else:
                bins["satisfied_difference"] += 1
        elif reach and c["breach"]:
            bins["agreed_breach"] += 1
        elif reach:
            bins["agreed_satisfied"] += 1
        else:
            bins["advisory_agreement"] += 1
    check(sum(bins.values()) - bins["right_alert_wrong_target"] == len(claims), "lost prediction")
    counts = Counter(measured=len(claims))
    counts.update(bins)
    counts["unusable"] = int(not claims)
    counts["invalid"] = len(primary.get("invalid", []))
    counts["alerts"] = sum(c.get("reproduced", False) for c in claims)
    vote = primary.get("vote", "not_asked")
    counts["vote_" + vote] += 1
    counts["kept_with_proof"] = int(vote == "keep" and primary["veto"])
    counts["silent_vote_later_proof"] = int(
        vote == "keep" and not primary["veto"] and data["follow"]["veto"]
    )
    counts["proof_without_alert"] = int(primary["veto"] and not data["repeat"]["veto"])
    counts["veto_despite_no_proven_forecast_error"] = int(
        primary["veto"] and not data["red"]["veto"]
    )
    counts["fresh_probe"] = int(data["follow"]["inputs"] > primary["inputs"])
    return counts


def audit_arm(row, g, arm):
    o = summary.outcome(row, g, arm, "clean")
    versions = g["versions"]
    initial = versions[row["start"]]
    item = row["arms"][arm]
    decision = row["decisions"][arm.removesuffix("_guided")]
    base = initial["clean"]
    v = item["delivered"]
    final = versions.get(v)
    repair = row["repairs"].get(item["requests"][-1], {}) if decision["veto"] else {}
    corrected = versions.get(repair.get("revision"))
    code = item.get("reason", item["outcome"])
    if code == "no_replacement":
        error = next(
            c["reply"].get("error") for c in row["calls"] if c["purpose"] == item["requests"][-1]
        )
        code = error or repair.get("rejected", "no_replacement")
    # The hidden checker is used only here. Count accidental protection and opportunity cost,
    # including when a new recheck prevented an otherwise passing edit from being delivered.
    report = {
        **o,
        "recheck_good_held": int(
            not v and "retest" in item and corrected is not None and corrected["clean"]
        ),
        "recheck_bad_held": int(
            not v and "retest" in item and corrected is not None and not corrected["clean"]
        ),
        "clean_not_strict": int(bool(final and final["clean"] and not final["strict"])),
        "witness_count": len(decision["proofs"]),
        "held_on_good": int(not v and base),
    }
    reason = code if code != "retain" else decision["stop"]
    return report, reason


def compare(focus, reference, groups):
    """Start-level changes plus ranges of paired gains after removing any one task or package."""
    shifts = {}
    for field in ("name", "package"):
        omitted = defaultdict(int)
        for r, a in groups:
            omitted[r["trial"][field]] += a[focus]["good"] - a[reference]["good"]
        delta = sum(omitted.values())
        shifts[field] = {k: delta - v for k, v in omitted.items()}
    cases = Counter()
    for _, a in groups:
        hi, lo = a[focus], a[reference]
        cases.update(
            better=int(hi["good"] > lo["good"]),
            worse=int(hi["good"] < lo["good"]),
            new_veto=int(hi["veto"] > lo["veto"]),
            removed_veto=int(hi["veto"] < lo["veto"]),
            same_veto_changed=int(hi["veto"] == lo["veto"] and hi["good"] != lo["good"]),
            delta_calls=hi["requests"] - lo["requests"],
            delta_tokens=hi["tokens"] - lo["tokens"],
            delta_cells=hi["cells"] - lo["cells"],
        )
    return {**cases, "without": shifts}


def panel(pairs):
    alerts = Counter()
    stops = {a: Counter() for a in PATHS}
    scores = {a: Counter() for a in PATHS}
    tactics = []
    cases = {}
    for r, g in pairs:
        k = r["trial"]["key"]
        attribution = evidence(r)
        alerts.update(attribution)
        states = {}
        explanations = {}
        for arm in PATHS:
            state, reason = audit_arm(r, g, arm)
            states[arm] = state
            scores[arm].update(state)
            stops[arm][reason] += 1
            explanations[arm] = reason
        cases[k] = {
            "forecasts": attribution,
            "result": explanations,
            "true_positive": [a for a, s in states.items() if s["caught"]],
            "false_positive": [a for a, s in states.items() if s["false_veto"]],
            "success": [a for a, s in states.items() if s["good"]],
        }
        tactics.append((r, states))
    return {
        "forecasts": alerts,
        "cases": cases,
        "stops": stops,
        "scores": scores,
        "differences": {a + "-" + b: compare(a, b, tactics) for a, b in summary.COMPARISONS},
    }


def entrance(primary):
    """Only numeric prespecified criteria. Engine and fault evidence are extra requirements."""
    out = {}
    for p in summary.PANELS:
        arms = primary[p]["clean"]["arms"]
        arm = arms["local_guided"]
        n = arm.get("n", 0)
        ok = arm.get("good", 0)
        q = {
            "enough": n >= (32 if p == "paired" else 10),
            "net": ok - arms["public"].get("good", 0) >= (6 if p == "paired" else 0),
            "intact": arm.get("lost", 0) == 0,
            "tokens": arm.get("tokens", 0) <= 4000 * n,
            "calls": arm.get("requests", 0) <= n,
            "reported": arm.get("unknown", 0) == 0,
        }
        if p == "paired":
            q["repeat"] = ok >= arms["repeat"].get("good", 0)
        out[p] = q
    return out


def data():
    rows = ledger.records()
    g = parse_json(grading.GRADES.read_text("utf8"))
    check(
        g["archive"] == text_hash(ledger.RECEIPTS) and g["seal"] == text_hash(ledger.SEAL),
        "unbound primary",
    )
    t = summary.report(rows, g["artifacts"])
    check(t == g["summary"] and set(PATHS) == set(campaign.ARMS), "unmatched primary")
    return list(zip(rows, g["artifacts"], strict=True)), t


def evaluate():
    pairs, t = data()
    active = [(r, g) for r, g in pairs if r["arms"]]
    lookup = {
        (r["trial"]["name"], r["start"]): r["trial"]["key"]
        for r, g in active
        if r["trial"]["panel"] == "paired"
    }
    check(len(lookup) == 32, "not 16 distinct pairs")
    unique = []
    repeats = {}
    for r, g in active:
        if r["trial"]["panel"] == "fresh":
            key = (r["trial"]["name"], r["start"])
            if key in lookup:
                repeats[r["trial"]["key"]] = lookup[key]
            else:
                unique.append((r, g))
    out = {"grades": text_hash(grading.GRADES), "same_task_and_start": repeats, "gate": entrance(t)}
    for p in ("paired", "fresh", "fresh_unique"):
        items = (
            unique
            if p == "fresh_unique"
            else [(r, g) for r, g in active if r["trial"]["panel"] == p]
        )
        v = panel(items)
        if p != "fresh_unique":
            for a, group in t[p]["clean"]["arms"].items():
                check(all(v["scores"][a][k] == n for k, n in group.items()), "primary mismatch")
        out[p] = v
    return out


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    data_set = evaluate()
    publish_or_check(FILE, data_set, p.parse_args().create)
    print(data_set["gate"], data_set["same_task_and_start"])
    for label in ("paired", "fresh", "fresh_unique"):
        print(label, data_set[label]["forecasts"])
