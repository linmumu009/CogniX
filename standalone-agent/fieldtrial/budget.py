"""Descriptive mechanisms behind delivery losses. No extrapolation to alternate completions."""
from __future__ import annotations

import argparse
from collections import Counter

from discovery.record import digest, load
from .analysis import ANALYSIS, by_id, cost
from .contract import BATCH, MODELS, T, check
from .evaluation import SHADOW, publish, verified

AUDIT = BATCH / "budget.json"


def count_decisions(rows):
    return dict(
        n=len(rows),
        delivered=sum(r["accepted"] for r in rows),
        correct_question=sum(r["correct_ask"] for r in rows),
        wrong=sum(r["wrong"] for r in rows),
        held=sum(r["hold"] for r in rows),
        last=dict(Counter(r["reason"] for r in rows)),
    )


def mismatch(items):
    return dict(
        n=len(items),
        pass_left=sum(a["pass_task"] for a, b in items),
        pass_right=sum(b["pass_task"] for a, b in items),
        different_pass=sum(a["pass_task"] != b["pass_task"] for a, b in items),
        different_outcome=sum(a["reason"] != b["reason"] for a, b in items),
        both_submit=sum(a["op"] == b["op"] == "submit" for a, b in items),
        different_submission=sum(
            a["op"] == b["op"] == "submit" and a["version"] != b["version"] for a, b in items
        ),
    )


def extra_turn(items, raw, start=1):
    # If we stopped here, none of these paths could have delivered or acquired new evidence.
    calls = [c for r in items for c in raw[r["id"]]["calls"][start:]]
    tools = [t for r in items for t in raw[r["id"]]["tools"]]
    check(all(len(raw[r["id"]]["calls"]) > start for r in items), "no continuation")
    return dict(**count_decisions(items), additional=cost(calls, tools))


def explain(rows, raw, observations):
    a = [r for r in rows if r["panel"] == "a"]
    b = [r for r in rows if r["panel"] == "b"]

    def calls(r):
        return raw[r["id"]]["calls"]

    result = {}
    # These are actual trajectories. A different per-call limit may change the whole response.
    result["limits"] = {}
    for arm in "DRFPHLS":
        cohort = [r for r in rows if r["arm"] == arm]
        stopped = [r for r in cohort if r["reason"] == "length"]
        result["limits"][arm] = dict(
            **count_decisions(cohort),
            terminal_length=len(stopped),
            unspent=sum(raw[r["id"]]["remaining"] for r in stopped),
            unspent_paths=sum(raw[r["id"]]["remaining"] > 0 for r in stopped),
            all_reasoning=sum(
                calls(r)[-1]["reply"].get("reasoning") == calls(r)[-1]["reply"].get("output", -1)
                for r in stopped
            ),
        )
    direct = [r for r in a if r["arm"] == "D" and r["accepted"]]
    result["direct_above"] = {
        str(n): sum(calls(r)[0]["reply"]["output"] > n for r in direct)
        for n in (T // 4, T // 2, 3 * T // 4)
    }
    result["prep"] = {}
    for arm in "FP":
        cohort = [r for r in a if r["arm"] == arm]
        failed = [r for r in cohort if r["note_failed"]]
        pre = [calls(r)[0] for r in failed]
        continued = [r for r in failed if len(calls(r)) == 2]
        result["prep"][arm] = dict(
            failed=len(failed),
            spent=cost(pre, []),
            recovered=extra_turn(continued, raw),
            valid=count_decisions([r for r in cohort if not r["note_failed"]]),
        )
    retries = [r for r in a if r["arm"] == "R" and r["retried"]]
    # A failed public check can trigger one more decision. Initial check time is already sunk.
    result["R_second"] = dict(
        **count_decisions(retries),
        additional=cost(
            [calls(r)[1] for r in retries], [t for r in retries for t in raw[r["id"]]["tools"][1:]]
        ),
    )
    # Matched cases where identical requests really occurred, including the same output cap.
    lookup = {(r["group"], r["arm"]): r for r in a}
    result["identical"] = {}
    for left, right in ("FR", "PR", "PF"):
        same = []
        for x in a:
            if x["arm"] != left or len(calls(x)) != 2 or not x["note_failed"]:
                continue
            y = lookup[x["group"], right]
            i = 0 if right == "R" else 1
            if len(calls(y)) == i + 1 and calls(x)[1]["request"] == calls(y)[i]["request"]:
                same.append((x, y))
        result["identical"][left + right] = mismatch(same)
    # An opening is counted only once. A last-reading view can hide an earlier discriminating point.
    starts = [r for r in b if r["arm"] == "H"]

    def opening(r):
        return [x for x in observations[r["id"]]["details"] if x["phase"] == "shared"]

    informative = [r for r in starts if any(x["hit"] or x["split"] for x in opening(r))]
    lost = [
        r["group"] for r in informative if not (opening(r)[-1]["hit"] or opening(r)[-1]["split"])
    ]
    result["investigation"] = dict(
        groups=len(starts),
        valid_prefix=sum(r["prefix"] == "observed" for r in starts),
        useful=len(informative),
        missing_in_last=len(lost),
        subsets={
            k: {
                arm: count_decisions([r for r in b if r["arm"] == arm and r["group"] in selection])
                for arm in "HLS"
            }
            for k, selection in (
                ("missing_in_last", lost),
                ("informative", [r["group"] for r in informative]),
            )
        },
        followed_up=count_decisions([r for r in b if r["extra_probe"]]),
        new_hit=count_decisions([r for r in b if r["later_discovery"]]),
        changed_intent=count_decisions([r for r in b if r["updated_choice"]]),
    )
    return result


def compute():
    _, archive, _, _ = verified()
    data = load(ANALYSIS)
    obs = load(SHADOW)
    check(data["archive"] == digest(archive) and data["shadow"] == digest(obs), "foreign inputs")
    raw = by_id([r for group in archive["records"] for r in group["rows"]])
    observations = by_id(obs)
    rows = data["rows"]
    check(set(raw) == set(by_id(rows)), "truncated rows")
    return dict(
        analysis=digest(data),
        total=explain(rows, raw, observations),
        models={
            m: explain([r for r in rows if r["model"] == m], raw, observations) for m in MODELS
        },
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--create", action="store_true")
    args = parser.parse_args()
    data = compute()
    publish(AUDIT, data, args.create)
    print("matched identical decisions", data["total"]["identical"])
    print(
        "truncated decisions", {k: v["terminal_length"] for k, v in data["total"]["limits"].items()}
    )
