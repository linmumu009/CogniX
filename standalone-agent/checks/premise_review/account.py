"""Check all physical costs and distinguish gains in accepted jobs from fewer escapes."""

from __future__ import annotations

from collections import Counter, defaultdict
from pathlib import Path

from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.premises import ledger, grading
from checks.premise_paths import ledger as supplement, grading as matched
from decision_agent.model import parse_json
from engineering.bridge import safe
from .history import HERE
from .tally import rebuild

FILE = HERE / "account.json"


def receipts(batches):
    table = defaultdict(Counter)
    attempts = []
    seen = set()
    for study, rows in batches:
        for r in rows:
            number = r["trial"]["key"]
            for c in r["calls"]:
                slot = c["debit"]
                unique = (slot["run"], slot["stage"], slot["turn"])
                check(unique not in seen and safe(c), "duplicated or unsafe physical request")
                seen.add(unique)
                role = c["purpose"]
                x = c["reply"]
                raw = x.get("total_tokens", 0)
                if "total_tokens" in x:
                    check(
                        raw == x["input_tokens"] + x["output_tokens"]
                        and x["output_tokens"] <= 6144,
                        "inconsistent usage",
                    )
                bill = {
                    "calls": 1,
                    "input": x.get("input_tokens", 0),
                    "output": x.get("output_tokens", 0),
                    "tokens": raw,
                    "us": c["us"],
                    "missing": int("total_tokens" not in x),
                    "errors": int("plan" not in x),
                }
                for name in ("all", study, study + "." + role, "role." + role):
                    table[name].update(bill)
                if "plan" not in x:
                    flag = x.get("error", "no_plan")
                    attempts.append(
                        {"study": study, "case": number, "purpose": role, "result": flag, **bill}
                    )
                    table["failure." + flag].update(bill)
    return table, attempts


def pair(keyed, source, alt):
    out = Counter()
    by_task = defaultdict(int)
    by_package = defaultdict(int)
    samples = defaultdict(list)
    for k, r, a, b in keyed:
        left, right = source(a, b), alt(a, b)
        obs = (
            "both"
            if left == right == "good"
            else "neither"
            if left != "good" and right != "good"
            else "gain"
            if right == "good"
            else "loss"
        )
        samples[obs].append(k)
        d = int(right == "good") - int(left == "good")
        by_task[r["task"]] += d
        by_package[r["package"]] += d
        out.update([obs])
        out.update([left + "_to_" + right])
    gain = sum(by_task.values())
    return {
        "counts": out,
        "examples": samples,
        "task_delta": by_task,
        "package_delta": by_package,
        "without": {k: gain - n for k, n in sorted(by_package.items())},
        "gain": gain,
    }


def audit(aa, bb, scores, additional):
    usage, attempts = receipts([("primary", aa), ("extra", bb)])
    check(
        usage["all"] == additional["combined"] and usage["extra"] == additional["added"],
        "two ledgers differ",
    )
    check(usage["all"]["calls"] <= ledger.CAP, "call excess")
    rows = []
    rejected = Counter()
    screened = []
    codes = Counter()
    for a, b in zip(aa, bb, strict=True):
        t = a["trial"]
        k = t["key"]
        g = scores[k]
        expanded = additional["detail"][k]
        if g["screened"]:
            check(not a["paths"] and not b["arms"] and not expanded, "bad screening")
            screened.append({"case": k, "task": t["task"], "draft": a["initial"]["draft"]})
            continue
        rows.append((k, t, g, expanded))
        rejected.update(a["review"]["model"]["rejected"])
        codes.update([a["initial"]["revision"]])
        for name, path in g["paths"].items():
            check(
                not path["missing"]
                and path["saved"]
                == int(path["outcome"] == "good" and bool(g["versions"]["start"]["failures"])),
                "invalid cost or save count",
            )
            if name == "public":
                continue
            res = a["paths"][name]
            check(path["action"] == res["release"], "recorded release changed")
            if path["action"] == "replace":
                check(
                    "follow" in res["steps"]
                    and not res["steps"]["follow"][name]["proof"]
                    and all(
                        z["state"] == "same"
                        for w in ("public", "retained")
                        for z in res["steps"][w]
                    ),
                    "weakened acceptance",
                )
        check(
            g["paths"]["fixed"]["outcome"] == expanded["arms"]["fixed.fixed"]["state"],
            "baseline drift",
        )

    def original(k):
        return lambda a, b: a["paths"][k]["outcome"]

    def secondary(k):
        return lambda a, b: b["arms"][k + ".local"]["state"]

    comparisons = {
        "joint_vs_public": pair(rows, original("public"), original("joint")),
        "joint_vs_fixed": pair(rows, original("fixed"), original("joint")),
        **{
            "matched_joint_vs_" + k: pair(rows, secondary(k), secondary("joint"))
            for k in ("model", "local", "fixed")
        },
        "matched_select_vs_joint": pair(rows, secondary("joint"), secondary("select")),
    }
    return {
        "usage": usage,
        "failures": attempts,
        "unique_initial": len(codes),
        "green": len(rows),
        "screened": screened,
        "rejected": rejected,
        "pairs": comparisons,
    }


def run(create=False):
    aa, bb = supplement.records()
    scores = parse_json(grading.REPORT.read_text("utf8"))
    additional = parse_json(matched.REPORT.read_text("utf8"))
    check(additional["first"] == text_hash(grading.REPORT), "score binding")
    primary = parse_json(grading.SUMMARY.read_text("utf8"))
    check(
        primary["archive"] == text_hash(ledger.RECEIPTS)
        and additional["archive"] == text_hash(supplement.RECEIPTS),
        "archive binding",
    )
    output = {
        "delivery": rebuild(aa, scores, primary["delivery"]),
        "matched": rebuild(aa, additional["detail"], additional["groups"], supplement=True),
        "inputs": {
            Path(p).parent.name + "/" + p.name: text_hash(p)
            for p in (
                ledger.RECEIPTS,
                supplement.RECEIPTS,
                grading.REPORT,
                grading.SUMMARY,
                matched.REPORT,
            )
        },
        **audit(aa, bb, scores, additional),
    }
    publish_or_check(FILE, output, create)
    print("group path good miss hold calls tokens")
    for title in ("delivery", "matched"):
        for k, totals in sorted(output[title]["all"].items()):
            print(title, k, *(totals[n] for n in ("good", "miss", "hold", "calls", "tokens")))
    print(output["usage"]["all"], output["screened"], output["pairs"]["joint_vs_fixed"]["counts"])


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    run(p.parse_args().create)
