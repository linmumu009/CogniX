"""Does permission to stop a release tell us enough to judge its replacement?

Optional, offline extension. Only a role answer about a separate calibration example
carries over to the same delegated scope. Recompute all program observations.
"""
from __future__ import annotations

from collections import Counter
from functools import lru_cache
from adjudication.review import authenticate
from checks.authority import clients, finite, lab
from checks.engineering.ledger import check
from checks.green_review.compatibility import publish_or_check
from discovery.record import digest
from scope_agent.decision import Charter, Check, clarify, settled
from .order import HERE

FILE = HERE / "renew.json"
BUDGETS = (2, 3, 4)


@lru_cache(None)
def restrict(c, possible):
    """Keep only compatible clients. No relabeling grants a new kind of obligation."""
    check(c.complete and 0 < possible <= c.all, "invalid remaining delegation")
    ids = tuple(i for i in range(len(c.worlds)) if possible & (1 << i))
    qs = tuple(
        Check(q.name, sum(1 << j for j, i in enumerate(ids) if q.rejects & (1 << i)), q.units)
        for q in c.probes
    )
    return Charter(
        c.owner, digest([c.revision, possible]), tuple(c.worlds[i] for i in ids), qs, True
    )


def continue_after(c, original, fields, binding, consult, cap):
    if not original["veto"] or original["verdict"] != "veto" or original["spent"] > cap:
        raise ValueError("unlicensed repair")
    if original["possible"] & ~original["violations"] or not c.complete:
        raise ValueError("insufficient authorization")
    charge = original["spent"]
    current = restrict(c, original["possible"])
    active = clarify(current, fields, binding, consult, cap - charge)
    check(
        not (
            {q["question"] for q in original["queries"]}
            & {q["question"] for q in active["queries"]}
        ),
        "re-asked a settled question",
    )
    return active["verdict"], active["spent"]


def facts(review):
    return {p["field"]: digest(p) for p in review["proofs"]}


def review_attempts(start, replacement, consult, cap):
    """Rebuild the veto from original evidence before consulting about a new artifact."""
    for a in (start, replacement):
        if a and "review" in a:
            authenticate(lab.mandate(), a["revision"], lab.questions(), a["review"])
    c = clients.charter()
    d = start["review"]
    first = clarify(c, facts(d), d["binding"], consult, 2)
    out = {
        "veto": first["veto"],
        "spent": first["spent"],
        "extra": 0,
        "outcome": "start",
        "continued": False,
        "reason": first["verdict"],
    }
    if not first["veto"]:
        return out
    out.update(outcome=None, reason="unverified")
    if not replacement or not replacement.get("confirmed") or "review" not in replacement:
        return out
    r = replacement["review"]
    if r["gaps"] or r["version"] == start["revision"]:
        return out
    verdict, extra = continue_after(c, first, facts(r), r["binding"], consult, cap)
    check(first["spent"] + extra <= cap, "over budget")
    return {
        **out,
        "extra": extra,
        "outcome": "replacement" if verdict == "no_veto" else None,
        "continued": extra > 0,
        "reason": verdict,
    }


def evaluate():
    c = clients.charter()
    totals = {str(b): Counter() for b in BUDGETS}
    primary = Counter()
    for i, w in enumerate(c.worlds):
        consult = lru_cache(None)(clients.contact(i))
        for prior in finite.all_facts():
            original = clarify(c, prior, "original", consult, 2)
            check(original["veto"] == bool(set(w) & prior.keys()), "unsound start")
            if not original["veto"]:
                continue
            for new in finite.all_facts():
                allowed = not set(w) & new.keys()
                status = settled(original["possible"], c.violations(new))
                primary.update(
                    n=1,
                    allowed=int(allowed),
                    resolved=int(status != "open"),
                    lost=int(allowed and status != "no_veto"),
                )
                for b in BUDGETS:
                    answer, extra = continue_after(c, original, new, "new", consult, b)
                    released = answer == "no_veto"
                    resolved = answer in {"no_veto", "veto"}
                    check(not resolved or allowed == released, "unsafe repair verdict")
                    check(extra == 0 or status == "open", "unnecessary follow-up")
                    cost = original["spent"] + extra
                    row = totals[str(b)]
                    row.update(
                        n=1,
                        allowed=int(allowed),
                        resolved=int(resolved),
                        lost=int(allowed and not released),
                        extra=extra,
                        spent=cost,
                    )
                    row["max"] = max(row["max"], cost)
    check(totals["4"]["resolved"] == primary["n"], "unexpected ambiguity")
    return {"initial_query_only": primary, "additional": totals}


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    data = evaluate()
    publish_or_check(FILE, data, p.parse_args().create)
    print(data)
