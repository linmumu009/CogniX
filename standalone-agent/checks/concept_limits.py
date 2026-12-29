"""Retrospective transfer of the 364 positional counterexamples from stage 5A/B."""

from __future__ import annotations

from collections import Counter
from itertools import combinations, product
import json
from random import Random

from concepts import Book
from concepts.history import import_reviews
from .concept_scope import World, worlds
from .concepts.cases import CRITERION, Data, card
from .concepts.oracle import require
from .concepts.study import audit, digest
from .inquiry_chain import handoff, play, screen_task


def swaps(a: str, b: str) -> list[str]:
    """External examiner only. Use one measured contrast, no access to the three hidden indices."""
    diff = [i for i, pair in enumerate(zip(a, b, strict=True)) if pair[0] != pair[1]]
    require(len(diff) == 1, "need a local contrast")
    i = diff[0]
    probes = [a, b]
    for x in (a, b):
        for j in range(len(x)):
            y = list(x)
            y[i], y[j] = y[j], y[i]
            probes.append("".join(y))
    return list(dict.fromkeys(probes))


def witness(laws: list[World], rows: dict[str, tuple[str, int]], state: Data) -> int:
    def possible(keys: list[str]) -> bool:
        return any(all(w.read(rows[k][0]) == rows[k][1] for k in keys) for w in laws)

    if state["state"] != "unexplained":
        require(
            possible(list(rows)) and state["state"] in ("ambiguous", "forming"), "spurious transfer"
        )
        return 0
    refutation = state["conflict"]
    require(not possible(refutation), "unfounded limitation")
    for k in refutation:
        require(possible([j for j in refutation if j != k]), "unnecessary witness")
    return len(refutation)


def trial(indices: tuple[int, ...], trigger: str, usual: int, laws: list[World]) -> Data:
    reads: dict[str, int] = {}

    def truth(x: str) -> int:
        return usual ^ int("".join(x[i] for i in indices) == trigger)

    def measure(x: str) -> int:
        require(x not in reads, "repeated prior measurement")
        reads[x] = truth(x)
        return reads[x]

    screened = play(screen_task(), measure)
    task = handoff(screened, 4)
    require(task is not None, "missing original probe")
    assert task is not None
    follow = play(task, measure)
    require(
        follow["status"] == "localized" and len(reads) == screened["spent"] + follow["spent"],
        "unreproducible prior contrast",
    )
    pair = follow["contrast"]["pair"]
    require(reads[pair[0]] != reads[pair[1]], "uninformative prior")
    prior = {
        "scope": "earlier",
        "criterion": CRITERION,
        "fields": task["fields"],
        "observations": [[k, v] for k, v in reads.items()],
    }
    b = Book()
    [report] = import_reviews(b, [prior])
    m = b.inspect(CRITERION)
    previous = witness(laws, {str(i): xy for i, xy in enumerate(reads.items(), 1)}, m)
    require(report["spent"] == len(reads), "lost historical charges")

    # Transfer the pair, append an irrelevant position and shuffle all columns.
    # The examiner buys a full audit. It is not an autonomous question by the agent.
    rng = Random("swap." + digest(pair))
    order = rng.sample(range(11), 11)
    translation = {"".join((x + "0")[j] for j in order): x for x in swaps(*pair)}
    t = card(rng, 11, list(translation))
    rows = {r["id"]: (r["x"], truth(translation[r["x"]])) for r in t["items"]}
    conflict = next(
        (
            [list(x), list(y)]
            for x, y in combinations(rows.values(), 2)
            if x[0].count("1") == y[0].count("1") and x[1] != y[1]
        ),
        None,
    )
    require(conflict is not None, "missing equal-count contradiction")
    fresh = audit(b, t, [v for x, v in rows.values()])
    require(
        fresh["spent"] == len(rows) and fresh["status"] == "unexplained",
        "ignored raw counterexample",
    )
    size = witness(laws, rows, b.inspect(CRITERION))
    plan = b.propose(CRITERION, "next", [2, 3, 4, 5, 6, 7], 64)
    require(
        plan["status"] == "unknown" and plan["reason"] == "outside_search",
        "funded an impossible family",
    )
    return {
        "prior_status": m["state"],
        "old_cost": len(reads),
        "earlier_witness": previous,
        "withdrawn_refinement": follow.get("withdrawn") is not None,
        "pair": pair,
        "new_cost": len(rows),
        "new_witness": size,
        "counterexample": conflict,
    }


def analyze() -> Data:
    laws = [w for _, w in worlds()]
    baseline = play(screen_task(), lambda x: 0)
    first = [e["before"]["question"]["input"] for e in baseline["history"][:10]]
    rows = []
    example = None
    for indices in combinations(range(10), 3):
        visible = {"".join(x[i] for i in indices) for x in first}
        for pattern in product("01", repeat=3):
            trigger = "".join(pattern)
            if trigger not in visible:
                for usual in (0, 1):
                    row = trial(indices, trigger, usual, laws)
                    rows.append(row)
                    if (indices, trigger, usual) == ((0, 1, 5), "010", 0):
                        example = row
    require(
        len(rows) == 364 and sum(r["withdrawn_refinement"] for r in rows) == 262,
        "different prior census",
    )
    return {
        "cases": len(rows),
        "digest": digest(rows),
        "from_prior": dict(Counter(r["prior_status"] for r in rows)),
        "prior_cost": sum(r["old_cost"] for r in rows),
        "additional_audit_cost": sum(r["new_cost"] for r in rows),
        "witness_size": dict(Counter(str(r["new_witness"]) for r in rows)),
        "example": example,
    }


if __name__ == "__main__":
    print(json.dumps(analyze(), indent=2, sort_keys=True))
