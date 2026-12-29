"""Predeclared paired statistics. Only archived numeric replies and counters are used."""

from __future__ import annotations

import argparse
import json
from collections import Counter, defaultdict
from math import comb
from random import Random
from statistics import median

from comparison.broker import load
from comparison.domain import fixture
from comparison.fixed import MODES
from comparison.native import CLIENTS
from copy_agent.files import Data

from .field_audit import FIELD, Fixed, verify
from .field_truth import as_list, witness
from .study_audit import check


def prob_at_least(n: int, k: int, p: float) -> float:
    return sum(comb(n, i) * p**i * (1 - p) ** (n - i) for i in range(k, n + 1))


def lower(k: int, n: int, tail: float) -> float:
    if k == 0:
        return 0.0
    a, b = 0.0, 1.0
    for _ in range(70):
        m = (a + b) / 2
        if prob_at_least(n, k, m) > tail:
            b = m
        else:
            a = m
    return (a + b) / 2


def paired(left: list[bool], right: list[bool]) -> Data:
    check(len(left) == len(right) > 0, "unmatched pairs")
    n = len(left)
    tally = Counter(zip(left, right, strict=True))
    wins, losses = tally[True, False], tally[False, True]
    d = wins + losses
    p = min(1.0, 2 * sum(comb(d, i) for i in range(1 + min(wins, losses))) / 2**d)

    # Bonferroni on the two discordance probabilities. Marginal two-sided
    # intervals each have coverage >= 97.5%, with 1.25% in each tail.
    def bounds(x: int) -> tuple[float, float]:
        return lower(x, n, 0.0125), 1 - lower(n - x, n, 0.0125)

    lo_w, hi_w = bounds(wins)
    lo_l, hi_l = bounds(losses)
    return {
        "n": n,
        "both": tally[True, True],
        "left_only": wins,
        "right_only": losses,
        "neither": tally[False, False],
        "delta": round((wins - losses) / n, 6),
        "conservative95": [round(max(-1.0, lo_w - hi_l), 6), round(min(1.0, hi_w - lo_l), 6)],
        "exact_two_sided_p": round(p, 8),
    }


def fixed_summary(fixed: Fixed, journals: Fixed) -> Data:
    yes = [r for r in fixed if r["minimum"] <= r["budget"]]
    no = [r for r in fixed if r["minimum"] > r["budget"]]
    out: Data = {"solvable": len(yes), "blocked": len(no)}
    for arm in ("agent", "specialist", "greedy"):
        times = [r[arm]["us"] for r in fixed]
        out[arm] = {
            "solved": sum(r[arm]["worst"] <= r["budget"] for r in yes),
            "stopped": sum(r[arm]["choice"] is None for r in no),
            "exact_gap": sum(r[arm]["gap"] == r["minimum"] - r["budget"] for r in no),
            "optimal": sum(r[arm]["worst"] == r["minimum"] for r in fixed),
            "median_us": median(times),
            "peak_us": max(times),
            "sum_us": sum(times),
        }
    groups = sorted({r["seed"] for r in fixed})
    for target, rows in (("success", yes), ("gap", no)):

        def ok(r: Data, arm: str) -> int:
            return int(
                r[arm]["worst"] <= r["budget"]
                if target == "success"
                else r[arm]["worst"] == r["minimum"]
            )

        for rival in ("greedy", "specialist"):
            blocks = [
                (
                    sum(ok(r, "agent") - ok(r, rival) for r in rows if r["seed"] == s),
                    sum(1 for r in rows if r["seed"] == s),
                )
                for s in groups
            ]
            rng = Random(1729)
            values = []
            for _ in range(10000):
                draw = rng.choices(blocks, k=len(blocks))
                den = sum(d[1] for d in draw)
                if den:
                    values.append(sum(d[0] for d in draw) / den)
            values.sort()
            outcomes = Counter((ok(r, "agent"), ok(r, rival)) for r in rows)
            out[f"{target}_vs_{rival}"] = {
                "both": outcomes[1, 1],
                "agent_only": outcomes[1, 0],
                "rival_only": outcomes[0, 1],
                "neither": outcomes[0, 0],
                "delta": round(sum(d[0] for d in blocks) / len(rows), 6),
                "cluster95": [round(values[int((len(values) - 1) * p)], 6) for p in (0.025, 0.975)],
            }
    out["by_condition"] = {
        m: {
            "solvable": sum(r["type"] == m for r in yes),
            "greedy_success": sum(
                r["type"] == m and r["greedy"]["worst"] <= r["budget"] for r in yes
            ),
            "exact_gap": sum(r["type"] == m and r["greedy"]["worst"] == r["minimum"] for r in no),
        }
        for m in MODES
    }
    out["recovery_misses"] = {
        k: [x["case"] for x in journals if x[k] != x["want"]]
        for k in ("agent", "priority", "no_expiry", "no_pending")
    }
    out["recovery_pairs"] = {}
    for rival in ("priority", "no_expiry", "no_pending"):
        outcomes = Counter((r["agent"] == r["want"], r[rival] == r["want"]) for r in journals)
        out["recovery_pairs"][rival] = {
            "both": outcomes[1, 1],
            "agent_only": outcomes[1, 0],
            "rival_only": outcomes[0, 1],
            "neither": outcomes[0, 0],
        }
    return out


def cost(events: Fixed) -> Data:
    return {
        "requests": len(events),
        "missing": sum("total_tokens" not in x["reply"] for x in events),
        "input": sum(e["reply"].get("input_tokens", 0) for e in events),
        "output": sum(e["reply"].get("output_tokens", 0) for e in events),
        "tokens": sum(e["reply"].get("total_tokens", 0) for e in events),
        "request_time_us": sum(e["wall_us"] for e in events),
        "peak_request_us": max((e["wall_us"] for e in events), default=0),
    }


def repair_summary(rows: Fixed) -> Data:
    valid = [r for r in rows if r["verified"]]
    calls = [e for r in rows for e in r["calls"]]
    return {
        "tasks": len(rows),
        "edited_pages": sum(r["copy"]["edits"] for r in valid),
        "confirmed": sum(not r["witness"][0] for r in valid),
        "delivered": len(valid),
        "refuted": sum(bool(r["witness"][0]) for r in valid),
        "rejected_before_measurement": sum(len(r["reasons"]) for r in rows),
        "measurements": sum(r["readings"] for r in rows),
        "failures": dict(Counter(r["status"] for r in rows if not r["verified"])),
        "before_read_failure": sum(not r["verified"] and not r["readings"] for r in rows),
        "after_read_failure": sum(not r["verified"] and r["readings"] for r in rows),
        "unaccepted_final": sum(not r["verified"] and r["final"] is not None for r in rows),
        "pages": sum(r["copy"]["pages"] for r in valid),
        "links": sum(r["copy"]["links"] for r in valid),
        "records": sum(r["records"] for r in valid),
        "operations": sum(r["copy"]["operations"] for r in valid),
        "applications": sum(r["copy"]["applications"] for r in valid),
        "pair_tests": sum(r["checked_pairs"] for r in valid),
        "median_us": median(r["duration_us"] for r in rows),
        "median_success_us": median(r["duration_us"] for r in valid) if valid else None,
        "overhead_us": sum(r["duration_us"] - r["verify_us"] - r["decision_us"] for r in rows)
        - sum(e["wall_us"] for e in calls),
        "total_us": sum(r["duration_us"] for r in rows),
        "peak_us": max(r["duration_us"] for r in rows),
        "decisions_us": sum(r["decision_us"] for r in rows),
        "verification_us": sum(r["verify_us"] for r in rows),
        "fixture_us": sum(r["fixture_us"] for r in rows),
        **cost(calls),
    }


def failures(cases: Fixed, rows: Fixed) -> Fixed:
    output = []
    for row in rows:
        if row["verified"]:
            continue
        item: Data = {
            "id": row["id"],
            "arm": row["arm"],
            "reason": row["status"],
            "measured": bool(row["readings"]),
            "proposed_final": row["final"] is not None,
        }
        if item["measured"] and item["proposed_final"] and row["history"]:
            case = next(c for c in cases if c["id"] == row["id"])
            task = fixture(case["seed"], case["family"])
            w = task.arms[case["side"]]
            facts = row["history"][-1][1]
            correct = [
                witness(facts["forecasts"][0], facts["actual"]),
                as_list(w.before),
                as_list(w.target),
            ]
            if len(row["final"]) == 3:
                item["mismatched"] = [
                    name
                    for name, actual, want in zip(
                        ("witness", "explanation", "edit"), row["final"], correct, strict=True
                    )
                    if actual != want
                ]
            else:
                item["mismatched"] = ["form"]
        output.append(item)
    return output


def report(sealed: Data, fixed: Fixed, journals: Fixed, rows: Fixed) -> Data:
    tasks = sealed["tasks"]["cases"]
    named: dict[str, dict[str, Data]] = defaultdict(dict)
    for r in rows:
        named[r["arm"]][r["id"]] = r
    out: Data = {
        "fixed": fixed_summary(fixed, journals),
        "all": {n: repair_summary(list(s.values())) for n, s in named.items()},
        "physical": cost([e for r in rows for e in r["calls"] if not e["reuse"]]),
        "logical": cost([e for r in rows for e in r["calls"]]),
        "shared": cost([e for r in rows for e in r["calls"] if e["reuse"]]),
        "fixture_us": sum({r["id"]: r["fixture_us"] for r in rows}.values()),
        "failures": failures(tasks, rows),
        "actual_trials_us": sum(r["duration_us"] for r in rows)
        - sum(e["wall_us"] for r in rows for e in r["calls"] if e["reuse"]),
        "pairs": {},
    }
    subset = [c["id"] for c in tasks if all(x in c["order"] for x in CLIENTS)]
    out["native_subset"] = {
        name: repair_summary([data[t] for t in subset])
        for name, data in named.items()
        if all(t in data for t in subset)
    }
    for name in ("plain", "simple", *CLIENTS):
        ids = sorted(named["checked"].keys() & named[name].keys())
        if not ids:
            continue
        left = [named["checked"][i]["verified"] for i in ids]
        right = [named[name][i]["verified"] for i in ids]
        both = [i for i in ids if named["checked"][i]["verified"] and named[name][i]["verified"]]
        out["pairs"][name] = {
            **paired(left, right),
            "both_costs": (
                {k: repair_summary([named[k][i] for i in both]) for k in ("checked", name)}
                if both
                else {}
            ),
        }
    out["families"] = {
        str(f): {
            a: dict(
                Counter(s[c["id"]]["status"] for c in tasks if c["family"] == f and c["id"] in s)
            )
            for a, s in named.items()
        }
        for f in range(3)
    }
    out["preflight_interventions"] = [
        r["id"] for r in rows if r["arm"] == "checked" and r["reasons"]
    ]
    out["matched_calls"] = sum(e["reuse"] for r in rows for e in r["calls"])
    if "plain" in out["pairs"]:
        main = out["pairs"]["plain"]
        out["primary"] = {
            "n": main["n"],
            "paired_delivery_difference": main["delta"],
            "threshold_met": main["delta"] >= 0.15,
            "significant": main["exact_two_sided_p"] < 0.05,
            "eligible_for_gain_claim": main["n"] == 24
            and main["delta"] >= 0.15
            and main["exact_two_sided_p"] < 0.05,
            "shared_full_dialogues": [
                i
                for i, r in named["checked"].items()
                if i in named["plain"]
                and [e["request"] for e in r["calls"]]
                == [e["request"] for e in named["plain"][i]["calls"]]
            ],
            "checked_specific_objections": [
                r["id"] for r in named["checked"].values() if any(k > 1 for k in r["reasons"])
            ],
        }
    out["per_task"] = [
        {
            "id": c["id"],
            "family": c["family"],
            **{k: named[k][c["id"]]["status"] for k in c["order"] if c["id"] in named[k]},
        }
        for c in tasks
    ]
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--write", action="store_true")
    args = ap.parse_args()
    summary = report(load(FIELD / "sealed.json"), *verify())
    path = FIELD / "summary.json"
    if args.write:
        with path.open("x", encoding="utf8", newline="\n") as f:
            json.dump(summary, f, indent=2, ensure_ascii=False, sort_keys=True)
            f.write("\n")
    else:
        check(json.loads(path.read_bytes()) == summary, "summary differs from evidence")
    print(
        json.dumps(
            {
                "physical": summary["physical"],
                "decisions": summary["fixed"]["solvable"],
                "passed": {n: x["delivered"] for n, x in summary["all"].items()},
                "primary": {
                    k: v for k, v in summary["pairs"]["plain"].items() if k != "both_costs"
                },
            }
        )
    )


if __name__ == "__main__":
    main()
