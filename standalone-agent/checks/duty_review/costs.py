"""Accounting across trial, policy and deployment. Include malformed and truncated answers."""
from __future__ import annotations

from collections import Counter
from checks.authority import clients
from checks.duty import summary
from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from decision_agent.model import parse_json
from . import impact, roles

FILE = impact.HERE / "costs.json"


def bill(items):
    by = Counter()
    for c in items:
        r = c["reply"]
        status = r.get("error", "ok")
        by.update(
            requests=1,
            model_us=c["us"],
            tokens=r.get("total_tokens", 0),
            output=r.get("output_tokens", 0),
            input=r.get("input_tokens", 0),
            unknown=int("total_tokens" not in r),
            truncated=int(status == "length"),
            truncated_tokens=r.get("total_tokens", 0) if status == "length" else 0,
        )
    return by


def reconcile(pairs, table):
    costs = {}
    for row, _ in pairs:
        receipt = row["trial"]["key"]
        for a in row["calls"]:
            code = (receipt, a["purpose"])
            check(code not in costs, "repeated physical attempt")
            costs[code] = a
    full = bill(costs.values())
    check(
        all(
            full[k] == v
            for k, v in table.items()
            if k in ("requests", "model_us", "tokens", "unknown")
        ),
        "unmatched charges",
    )
    return {
        "physical": full,
        "drafts": bill([c for c in costs.values() if c["purpose"] == "draft"]),
        "excluded": bill([c for r, g in pairs if r.get("excluded") for c in r["calls"]]),
        "uses": {
            k: bill([a for a in costs.values() if a["purpose"].split("-")[0] == k])
            for k in sorted({a["purpose"].split("-")[0] for a in costs.values()})
        },
    }


def main_costs(pairs, stats):
    out = reconcile(pairs, stats["physical"]["total"])
    for p in summary.PANELS:
        members = [(r, g) for r, g in pairs if r["trial"]["panel"] == p]
        arms = {}
        for name, z in stats[p]["clean"]["arms"].items():
            physical = []
            fees = []
            failed = Counter()
            for r, g in members:
                physical.extend(c for c in r["calls"] if c["purpose"] == "draft")
                if not r["arms"]:
                    continue
                a = r["arms"][name]
                requests = [c for c in r["calls"] if c["purpose"] in a["requests"]]
                check(len(requests) == len(a["requests"]), "incorrect charge list")
                physical.extend(requests)
                fees.append(bill(requests)["tokens"])
                if a["outcome"] == "hold":
                    failure = a["reason"]
                    if failure == "no_replacement":
                        call = next(c for c in requests if c["purpose"] == a["requests"][-1])
                        failure = call["reply"].get("error", failure)
                    failed[failure] += 1
            check(sum(fees) == z.get("tokens", 0) and len(fees) == z.get("n", 0), "unmatched costs")
            check(sum(failed.values()) == z.get("hold", 0), "unmatched failure count")
            all_cost = bill(physical)
            arms[name] = {
                "all_planned": len(members),
                "including_drafts": all_cost,
                "per_green": z["tokens"] / len(fees) if fees else None,
                "maximum": max(fees, default=0),
                "held": failed,
                "over_4000": sum(n > 4000 for n in fees),
            }
        out[p] = arms
    return out


def client_costs(pairs, stats):
    out = reconcile(pairs, stats["physical"])
    # For each distinct submission, all conditional role outcomes share one repair response.
    # Count a request once for each client requiring it, then weight each client equally.
    n = len(clients.PROFILES)
    mix = {}
    facts = parse_json(roles.FILE.read_text("utf8"))["all"]["counts"]
    for a, aggregate in facts.items():
        counts = Counter()
        max_cost = 0
        min_cost = 0
        for r, g in pairs:
            if not r["roles"]:
                continue
            required = sum(int(client[a]["veto"]) for client in r["roles"])
            ask = bill(c for c in r["calls"] if c["purpose"] == "repair")
            if required:
                check(ask["requests"] == 1, "missing shared offer")
                max_cost += ask["tokens"]
            if required == n:
                min_cost += ask["tokens"]
            counts.update({k: v * required for k, v in ask.items()})
        check(
            all(counts[k] == aggregate[k] for k in ("requests", "tokens", "model_us", "unknown")),
            "wrong policy charge",
        )
        mix[a] = {
            "expected": {k: v / n for k, v in counts.items()},
            "min_tokens": min_cost,
            "max_tokens": max_cost,
        }
    out["per_submission_mixture"] = mix
    return out


def evaluate():
    a, t = impact.data()
    b, u = roles.data()
    main = main_costs(a, t)
    transfer = client_costs(b, u)
    return {
        "main": main,
        "transfer": transfer,
        "total": main["physical"] + transfer["physical"],
        "primary_archive": text_hash(impact.ledger.RECEIPTS),
        "client_archive": text_hash(roles.ledger.RECEIPTS),
    }


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    data = evaluate()
    publish_or_check(FILE, data, p.parse_args().create)
    print("total", data["total"])
