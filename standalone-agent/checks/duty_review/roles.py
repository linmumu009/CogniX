"""Stage eight transfer diagnostics. Do not count the model's time twelve times."""
from __future__ import annotations

from collections import Counter, defaultdict

from checks.authority import campaign, clients, evaluation, ledger
from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from decision_agent.model import parse_json
from .order import HERE
from .renew import BUDGETS, review_attempts

FILE = HERE / "roles.json"


def data():
    rows = ledger.records()
    g = parse_json(evaluation.GRADES.read_text("utf8"))
    check(
        g["archive"] == text_hash(ledger.RECEIPTS) and g["seal"] == text_hash(ledger.SEAL),
        "unbound secondary",
    )
    scores = evaluation.report(rows, g["results"])
    check(scores == g["summary"], "different transfer summary")
    return list(zip(rows, g["results"], strict=True)), scores


def impact(row, assessment):
    results = {arm: Counter() for arm in campaign.ARMS}
    issued = {str(cap): Counter() for cap in BUDGETS}
    extra_roles = {}
    regret = Counter()
    h = Counter()
    for i, acts in enumerate(row["roles"]):
        for arm in campaign.ARMS:
            results[arm].update(evaluation.single(row, assessment, i, arm))
        ask = acts["ask2"]
        full = acts["all"]
        oracle = acts["known"]
        h[str(ask["spent"])] += 1
        regret.update(
            veto_vs_all=int(ask["veto"] != full["veto"]),
            outcome_vs_all=int(ask["outcome"] != full["outcome"]),
            veto_vs_known=int(ask["veto"] != oracle["veto"]),
            outcome_vs_known=int(ask["outcome"] != oracle["outcome"]),
            ambiguous_but_settled=int(
                ask["possible"].bit_count() > 1 and ask["status"] in ("veto", "no_veto")
            ),
            scope_uncertain=int(ask["status"].startswith("unresolved")),
            not_covering_true_role=int(not ask["possible"] & (1 << i)),
        )
        old = assessment["start"]["pass"][i]
        alt = row["attempts"].get("replacement")
        for cap in BUDGETS:
            # Recheck only when a replacement could change the disposition.
            action = review_attempts(row["attempts"]["start"], alt, clients.contact(i), cap)
            check(
                action["veto"] == ask["veto"] and action["spent"] == ask["spent"],
                "initial authority changed",
            )
            out = action["outcome"]
            if out != ask["outcome"]:
                check(ask["outcome"] is None and out == "replacement", "unexpected revision")
                extra_roles.setdefault(str(cap), []).append(i)
            valid = bool(out and assessment[out]["pass"][i])
            issued[str(cap)].update(
                n=1,
                eligible=int(old),
                good=int(valid),
                gained=int(not old and valid),
                lost=int(old and not valid),
                bad=int(bool(out) and not valid),
                false_veto=int(old and action["veto"]),
                hold=int(out is None),
                extra=action["extra"],
                queries=action["spent"] + action["extra"],
                accepted_extra=int(out != ask["outcome"]),
                outcome_vs_known=int(out != oracle["outcome"]),
            )
    return {
        "counts": results,
        "renew": issued,
        "changed": extra_roles,
        "comparisons": regret,
        "queries": h,
        "varies": int(
            0 < results["ask2"]["caught"] + results["ask2"]["false_veto"] < len(clients.PROFILES)
        ),
    }


def combine(groups):
    totals = {}
    for name in ("counts", "renew", "comparisons", "queries"):
        aggregate = defaultdict(Counter) if name in ("counts", "renew") else Counter()
        for record in groups:
            if isinstance(aggregate, Counter):
                aggregate.update(record[name])
            else:
                for arm, a in record[name].items():
                    aggregate[arm].update(a)
        # Keep Counter's recorded zeroes as part of the audit trail.
        totals[name] = dict(aggregate)
    totals.update(starts=len(groups), varies=sum(r["varies"] for r in groups))
    return totals


def evaluate():
    pairs, frozen = data()
    by = {}
    keys = defaultdict(list)
    identical = defaultdict(list)
    for row, g in pairs:
        if not row["roles"]:
            continue
        k = row["trial"]["key"]
        by[k] = impact(row, g["assessment"])
        keys[row["trial"]["cohort"]].append(k)
        identical[row["attempts"]["start"]["revision"]].append(k)
    panels = {}
    for p in evaluation.PANELS:
        panels[p] = combine([by[k] for k in keys[p]])
        check(not keys[p] or panels[p]["counts"] == frozen[p], "different secondary totals")
    # Keep the first trial number only for duplicate bytes. The results include its own paid repair.
    first = [v[0] for v in identical.values()]
    return {
        "grades": text_hash(evaluation.GRADES),
        "by_start": by,
        "panels": panels,
        "same_bytes": [v for v in identical.values() if len(v) > 1],
        "deduplicated": combine([by[k] for k in first]),
        "all": combine(list(by.values())),
    }


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    x = evaluate()
    publish_or_check(FILE, x, p.parse_args().create)
    print(x["same_bytes"], x["all"]["comparisons"], x["all"]["queries"], x["all"]["varies"])
    print(x["all"]["renew"])
