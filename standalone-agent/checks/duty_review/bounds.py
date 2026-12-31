"""Independent minimax calculation and counterexamples for the finite caller model.

Enumerate literal sets of clients, operating only on concrete client observations.
There are two moves. The replacement's observed fields become known only after a veto.
"""
from __future__ import annotations
from collections import Counter
from functools import lru_cache
from itertools import combinations

from checks.authority import clients, finite
from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from decision_agent.model import parse_json
from .renew import FILE as RENEW
from .order import HERE

FILE = HERE / "bounds.json"


def evaluate():
    profiles = clients.PROFILES
    everyone = frozenset(range(len(profiles)))
    # Build the truth table from the clients, independently of the planner's bit masks.
    questions = {
        k: frozenset(i for i in everyone if clients.contact(i)("bound", k).rejects)
        for k in clients.EXAMPLES
    }
    orders = {
        tuple(facts): frozenset(
            i for i, w in enumerate(profiles) if set(facts) & set(clients.project(w))
        )
        for facts in finite.all_facts()
    }
    labels = set(orders.values())

    @lru_cache(None)
    def bound(live, must, first):
        if not live & must:
            return 0
        if live <= must:
            # The decision to veto is settled. Only now is the repair information available.
            return max(bound(live, after, False) for after in labels) if first else 0
        options = [
            1 + max(bound(live & q, must, first), bound(live - q, must, first))
            for q in questions.values()
            if live & q and live - q
        ]
        check(options, "no separating question")
        return min(options)

    steps = [
        {
            "fields": list(facts),
            "one": bound(everyone, must, False),
            "both": bound(everyone, must, True),
        }
        for facts, must in orders.items()
    ]
    actual = parse_json(RENEW.read_text("utf8"))["additional"]
    cost = max(s["both"] for s in steps)
    check(
        not actual[str(cost)]["lost"] and actual[str(cost)]["max"] == cost,
        "strategy differs from minimax bound",
    )

    # One consistent wrong bit in these six distinct tests cannot in general be corrected.
    vectors = {i: tuple(i in group for group in questions.values()) for i in everyone}
    distance = Counter()
    witness = None
    affected = set()
    for i, j in combinations(sorted(everyone), 2):
        mismatch = [k for k, u, v in zip(questions, vectors[i], vectors[j], strict=True) if u != v]
        distance[str(len(mismatch))] += 1
        check(mismatch, "indistinguishable even without errors")
        if len(mismatch) <= 2:
            disagree = [k for k, v in orders.items() if (i in v) != (j in v)]
            affected.update(disagree)
            if len(mismatch) == 1 and (witness is None or mismatch == ["notify"]):
                witness = {
                    "a": profiles[i],
                    "b": profiles[j],
                    "questions": mismatch,
                    "fields": min(disagree, key=len),
                    "answers": [vectors[i], vectors[j]],
                }
    return {
        "renew": text_hash(RENEW),
        "distinct_requirements": len(labels),
        "steps": steps,
        "worst": {"one": max(s["one"] for s in steps), "both": cost},
        "distances": distance,
        "affected_field_sets": len(affected),
        "witness": witness,
        "questions": list(questions),
    }


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    z = evaluate()
    publish_or_check(FILE, z, p.parse_args().create)
    print(z["worst"], z["distances"], z["witness"], z["affected_field_sets"])
    print([v["fields"] for v in z["steps"] if v["both"] == z["worst"]["both"]])
