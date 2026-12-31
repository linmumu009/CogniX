"""Count actual deliveries, missed errors, accidental losses and gross per-policy costs."""
from __future__ import annotations
from collections import Counter

from checks.engineering.ledger import check
from decision_agent.model import parse_json
from discovery.record import digest
from . import campaign

PANELS = ("paired", "fresh")
LENSES = ("clean", "upstream", "strict")
COMPARISONS = (
    ("red", "repeat"),
    ("direct", "red"),
    ("follow", "direct"),
    ("follow", "repeat"),
    ("follow", "fixed"),
    ("select", "fixed"),
    ("local", "fixed"),
    ("local", "sweep"),
    ("local", "follow"),
    ("local_guided", "local"),
    ("follow_guided", "follow"),
    ("local_guided", "public"),
    ("local_guided", "repeat"),
    ("local_guided", "sweep_guided"),
)


def price(calls):
    return {
        "requests": len(calls),
        "unknown": sum("total_tokens" not in a["reply"] for a in calls),
        "tokens": sum(a["reply"].get("total_tokens", 0) for a in calls),
        "model_us": sum(a["us"] for a in calls),
    }


def outcome(row, grade, arm, lens):
    item = row["arms"][arm]
    d = row["decisions"][arm.removesuffix("_guided")]
    inv = {a["purpose"]: a for a in row["calls"]}
    actions = [row["costs"][k] for k in item["steps"]]
    old = grade["versions"][row["start"]][lens]
    ok = item["delivered"] is not None
    good = ok and grade["versions"][item["delivered"]][lens]
    veto = d["veto"]
    return {
        "n": 1,
        "original_good": int(old),
        "good": int(good),
        "gained": int(not old and good),
        "lost": int(old and not good),
        "veto": int(veto),
        "false_veto": int(old and veto),
        "caught": int(not old and veto),
        "false_hold": int(old and not ok),
        "hold": int(not ok),
        "released_bad": int(ok and not good),
        "unseen": int(not old and not veto),
        "broken": int(old and ok and not good),
        "replaced": int(item["outcome"] == "replace"),
        "retested": int("retest" in item),
        "invited": int(d["invited"]),
        "gaps": int(bool(d["gaps"])),
        "incomplete": int(bool(d["residual"])),
        "model_alerts": sum(1 for c in d["claims"] if c.get("reproduced")),
        "cells": sum(a["cells"] for a in actions),
        "local_us": sum(a["us"] for a in actions),
        **price([inv[p] for p in item["requests"]]),
    }


def aggregate(pairs, lens):
    group = {}
    per_task = {a: Counter() for a in campaign.ARMS}
    for arm in campaign.ARMS:
        counts = Counter()
        for row, grade in pairs:
            o = outcome(row, grade, arm, lens)
            counts.update(o)
            per_task[arm][row["trial"]["name"]] += o["good"]
        check(
            counts["good"] + counts["hold"] + counts["released_bad"] == counts["n"]
            and counts["gained"] - counts["lost"] == counts["good"] - counts["original_good"]
            and counts["false_hold"] + counts["broken"] == counts["lost"]
            and counts["caught"] + counts["false_veto"] == counts["veto"],
            "inconsistent outcomes",
        )
        group[arm] = dict(counts)
    return {
        "arms": group,
        "contrasts": {a + "-" + b: compare(per_task[a], per_task[b]) for a, b in COMPARISONS},
    }


def compare(left, right):
    changes = {k: left[k] - right[k] for k in left}
    diff = sum(changes.values())
    hist = Counter({0: 1})
    for v in changes.values():
        h = Counter()
        for t, n in hist.items():
            h[t + v] += n
            h[t - v] += n
        hist = h
    return {
        "tasks": changes,
        "delta": diff,
        "sign_reference": sum(n for v, n in hist.items() if abs(v) >= abs(diff))
        / sum(hist.values()),
    }


def report(rows, grades):
    billing = {}
    calls = [a for r in rows for a in r["calls"]]
    for name in ("draft", "forecast", "unassisted", "witness", "total"):
        group = [a for a in calls if name == "total" or a["purpose"].split("-")[0] == name]
        billing[name] = {
            **price(group),
            "input": sum(a["reply"].get("input_tokens", 0) for a in group),
            "output": sum(a["reply"].get("output_tokens", 0) for a in group),
            "errors": dict(
                Counter(a["reply"].get("error", a["reply"].get("end", "ok")) for a in group)
            ),
        }
    pairs = list(zip(rows, grades, strict=True))
    check(all(r["trial"]["key"] == g["trial"] for r, g in pairs), "misaligned grades")
    out = {
        "physical": billing,
        "excluded": {r["trial"]["key"]: r["excluded"] for r in rows if not r["arms"]},
    }
    for panel in PANELS:
        chosen = [(r, g) for r, g in pairs if r["arms"] and r["trial"]["panel"] == panel]
        out[panel] = {lens: aggregate(chosen, lens) for lens in LENSES}
    return out


def show(stats):
    print("physical", stats["physical"]["total"])
    for panel in PANELS:
        print(panel, "green/good/gained/lost/false veto/hold/bad/requests/tokens/cells")
        for a, r in stats[panel]["clean"]["arms"].items():
            print(
                a,
                *[
                    r.get(k, 0)
                    for k in (
                        "n",
                        "good",
                        "gained",
                        "lost",
                        "false_veto",
                        "hold",
                        "released_bad",
                        "requests",
                        "tokens",
                        "cells",
                    )
                ],
            )


def tables():
    from .ledger import records, RECEIPTS, SEAL
    from .grading import GRADES
    from checks.engineering.ledger import text_hash

    g = parse_json(GRADES.read_text("utf8"))
    check(g["archive"] == text_hash(RECEIPTS) and g["seal"] == text_hash(SEAL), "different archive")
    stats = report(records(), g["artifacts"])
    check(digest(stats) == digest(g["summary"]), "different table")
    show(stats)
