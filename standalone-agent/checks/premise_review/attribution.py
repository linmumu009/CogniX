"""Which interventions were sufficient, and what exactly did the extra audit save?"""

from __future__ import annotations

from collections import Counter, defaultdict
from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.premises import tasks, grading, ledger
from decision_agent.model import parse_json
from discovery.record import encode
from . import evidence
from .history import HERE

FILE = HERE / "effects.json"


def compact(job, view, index, errors):
    p = view["selected"][view["index"]]
    changed = len(p["edits"])
    tests = list(evidence.subedits(job, p))
    valid = [
        (n, index[encode(x)]) for n, x in tests if encode(x) in index and index[encode(x)] in errors
    ]
    check(valid, "counterexample missing from the common set")
    smallest, witness = min(valid)
    return {
        "before": changed,
        "minimum": smallest,
        "one": witness,
        "alternatives": sum(n == smallest for n, _ in valid),
        "tried": len(tests),
        "suggested": p["origin"] == "model",
    }


def study(row, score, g):
    key = row["trial"]["key"]
    j = tasks.get(row["trial"]["task"])
    ids = g["versions"][key]
    index = {encode(p): i for i, p in enumerate(g["inputs"])}
    errs = {k: set(g["observations"][rid]["errors"]) for k, rid in ids.items()}
    unknown = {k: g["observations"][rid]["unknown"] for k, rid in ids.items()}
    check(not any(unknown.values()), "cannot classify unavailable readings")

    def good(k):
        return not (errs[k] or score["versions"][k]["failures"])

    claims = {}
    for name, r in row["review"].items():
        if r["proof"]:
            claims[name] = compact(j, r, index, errs["start"])
    result = {}
    for arm, p in score["paths"].items():
        chosen = p["version"]
        outcome = "hold" if chosen is None else "good" if good(chosen) else "miss"
        result[arm] = {
            "outcome": outcome,
            "veto_on_clean": int(bool(p["veto"]) and good("start")),
            "saved": int(not good("start") and outcome == "good"),
            "regressed": int(good("start") and outcome != "good"),
        }
    comparisons = {}
    for arm, path in row["paths"].items():
        if not row["review"][arm]["proof"]:
            continue
        steps = path["steps"]
        seen = steps.get("retained")
        witness = row["review"][arm]["index"]
        success = bool(seen and seen[witness]["state"] == "same")
        passed = "follow" in steps
        release = {"example": success, "all_previous": passed}
        for rule in ("fixed", "joint", "local"):
            release[rule] = passed and not steps["follow"][rule]["proof"]
        status = {
            k: "hold" if not v else "good" if good(arm) else "miss" for k, v in release.items()
        }
        check(status[arm] == result[arm]["outcome"], "wrong decision attribution")
        new = {}
        for rule, view in steps.get("follow", {}).items():
            if view["proof"]:
                claims[arm + "/" + rule] = compact(j, view, index, errs[arm])
                new[rule] = {
                    "previous": view["prior"]["state"],
                    "input": index[encode(view["prior"]["input"])],
                }
        entry = {"reason": path["reason"], "status": status, "follow": new}
        if arm in ids:
            hidden_start = set(score["versions"]["start"]["failures"])
            hidden_end = set(score["versions"][arm]["failures"])
            entry.update(
                code=ids[arm],
                introduced=len(errs[arm] - errs["start"]),
                solved=len(errs["start"] - errs[arm]),
                remaining=len(errs["start"] & errs[arm]),
                hidden_new=len(hidden_end - hidden_start),
                hidden_fixed=len(hidden_start - hidden_end),
            )
        comparisons[arm] = entry
    return {
        "errors": {k: len(v) for k, v in errs.items()},
        "claims": claims,
        "deliveries": result,
        "repairs": comparisons,
    }


def totals(entries):
    outcome = defaultdict(Counter)
    matched = defaultdict(Counter)
    reasons = Counter()
    moves = defaultdict(Counter)
    versions = set()
    sources = defaultdict(Counter)
    for v in entries:
        for k, claim in v["claims"].items():
            sources[k].update(
                n=1,
                one=int(claim["minimum"] == 1),
                reduced=int(claim["minimum"] < claim["before"]),
                proposals=int(claim["suggested"]),
            )
        for k, w in v["deliveries"].items():
            outcome[k].update([w["outcome"]])
            outcome[k].update({n: x for n, x in w.items() if type(x) == int})
        for arm, w in v["repairs"].items():
            reasons.update([w["reason"]])
            if "code" in w:
                versions.add(w["code"])
            for name, decision in w["status"].items():
                matched[name].update([decision])
                moves[name].update(
                    fresh=int(name in w["follow"]),
                    introduced=int(w["follow"].get(name, {}).get("previous") == "same"),
                    removes_issue_only_miss=int(
                        w["status"]["example"] == "miss" and decision == "hold"
                    ),
                )
    return {
        "programs": len(versions),
        "delivery": outcome,
        "matched": matched,
        "reasons": reasons,
        "moves": moves,
        "claims": sources,
    }


def run(create=False):
    groups = evidence.read()
    rows = evidence.starts(ledger.records())
    score = parse_json(grading.REPORT.read_text("utf8"))
    details = {k: study(r, score[k], groups[r["trial"]["task"]]) for k, r in rows.items()}
    summary = {"all": totals(details.values())}
    for name, flag in (("live", True), ("controlled", False)):
        summary[name] = totals(
            d for k, d in details.items() if (rows[k]["trial"]["origin"] == "live") == flag
        )
    data = {
        "scores": text_hash(grading.REPORT),
        "matrix": text_hash(evidence.MATRIX),
        "summary": summary,
        "detail": details,
    }
    publish_or_check(FILE, data, create)
    for k, t in summary.items():
        print(k, t["programs"], dict(t["delivery"]), dict(t["moves"]))


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--create", action="store_true")
    run(parser.parse_args().create)
