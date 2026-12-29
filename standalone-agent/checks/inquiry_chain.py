"""Post-hoc composition of two unchanged inquiry tasks on the agent's own evidence."""

from __future__ import annotations

import argparse
from collections import Counter
from itertools import combinations, product
import json
from typing import Callable

from inquiry.agent import Inquiry

from .inquiry.oracle import Data, require


def play(task: Data, measure: Callable[[str], int]) -> Data:
    session = Inquiry(task)
    while (state := session.decide())["status"] == "ask":
        question = state["question"]
        session.receive({"ticket": question["ticket"], "value": measure(question["input"])})
    return session.result()


def handoff(state: Data, budget: int) -> Data | None:
    """No access to the world, trigger, right answer, or expected diagnosis."""
    if state["status"] != "conflict" or not state["history"]:
        return None
    previous = state["history"][-1]["before"]
    if "candidate" not in previous:
        return None
    rule = previous["candidate"]
    fields = [f"x{i + 1}" for i in range(len(previous["question"]["input"]))]
    return {
        "scope": state["scope"] + "/review",
        "task": "review",
        "fields": fields,
        "focus": [fields[i - 1] for i in rule["columns"]],
        "actions": ["0", "1"],
        "policy": {x: str(y) for x, y in rule["table"].items()},
        "records": [
            {"id": f"r{i}", "x": e["before"]["question"]["input"], "ok": [str(e["reply"])]}
            for i, e in enumerate(state["history"], 1)
        ],
        "budget": budget,
        "vary": fields,
    }


def screen_task() -> Data:
    return dict(task="screen", scope="chain", size=10, budget=22, premise="open", seen={})


def trial(indices: tuple[int, ...], trigger: str, usual: int) -> Data:
    """Run the hidden world, then independently score the complete trace."""
    reads: dict[str, int] = {}

    def measure(x: str) -> int:
        require(x not in reads and len(x) == 10 and set(x) <= {"0", "1"}, "invalid experiment")
        reads[x] = usual ^ int("".join(x[i] for i in indices) == trigger)
        return reads[x]

    start = play(screen_task(), measure)
    survey = handoff(start, budget=4)
    require(survey is not None, "no investigation after contradiction")
    assert survey is not None
    previous = start["history"][-1]["before"]
    q = previous["question"]
    require(q["prediction"] == usual != start["history"][-1]["reply"], "not a self-refutation")
    require(survey["policy"] == {"": str(usual)} and not survey["focus"], "changed prior")
    require(survey["records"] and len(survey["records"]) == len(reads), "missing observations")
    prior = Inquiry(survey).decide()
    conjecture = next(q["add"] for q in prior["questions"] if q["kind"] == "representation")
    keep = [survey["fields"].index(f) for f in conjecture]

    def view(x: str) -> str:
        return "".join(x[i] for i in keep)

    require(
        len({(view(x), y) for x, y in reads.items()}) == len({view(x) for x in reads}),
        "bad initial refinement",
    )
    end = play(survey, measure)
    require(end["errors"] == [1, 1, 0, 0], "did not diagnose the lost distinction")
    require(end["status"] == "localized" and end["spent"] <= 4, "missing local contrast")
    a, b = end["contrast"]["pair"]
    diff = [i for i in range(len(a)) if a[i] != b[i]]
    require(len(diff) == 1 and diff[0] in indices and reads[a] != reads[b], "unrelated witness")
    require(end["contrast"]["results"] == [reads[a], reads[b]], "changed verdict")
    require(len(reads) == start["spent"] + end["spent"], "unaccounted observation")
    rejected = end.get("withdrawn")
    if rejected:
        left, right = rejected["pair"]
        require(rejected["add"] == conjecture and view(left) == view(right), "unrelated revision")
        require(reads[left] != reads[right], "unfounded withdrawal")
    else:
        require(
            len({(view(x), y) for x, y in reads.items()}) == len({view(x) for x in reads}),
            "failed to withdraw after new evidence",
        )
    require("answer" not in end and "research" in end, "confused a witness with a global rule")
    return {
        "first_prediction": previous["candidate"],
        "challenge": [q["input"], q["prediction"], reads[q["input"]]],
        "screen_cost": start["spent"],
        "review_errors": end["errors"],
        "proposed_columns": conjecture,
        "follow_up": [[e["before"]["question"]["input"], e["reply"]] for e in end["history"]],
        "local_evidence": end["contrast"],
        "withdrawn_refinement": end.get("withdrawn"),
        "next_question": end["research"]["text"],
    }


def all_hidden() -> Data:
    """Re-use the fixed ten-column census. There are no new independent samples."""
    quiet = play(screen_task(), lambda x: 0)
    require(quiet["status"] == "unknown" and handoff(quiet, 4) is None, "invented contradiction")
    first = [e["before"]["question"]["input"] for e in quiet["history"][:10]]
    counts: Counter[int] = Counter()
    withdrawn = total = 0
    for indices in combinations(range(10), 3):
        observed = {"".join(x[i] for i in indices) for x in first}
        for bits in product("01", repeat=3):
            trigger = "".join(bits)
            if trigger in observed:
                continue
            for usual in (0, 1):
                out = trial(indices, trigger, usual)
                cost = len(out["follow_up"])
                counts[cost] += 1
                withdrawn += int(out["withdrawn_refinement"] is not None)
                total = max(total, out["screen_cost"] + cost)
    require(sum(counts.values()) == 364, "incomplete census")
    return {
        "follow_up_costs": dict(counts),
        "max_combined": total,
        "withdrawn_refinements": withdrawn,
        "constant_control": quiet["status"],
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--all", action="store_true", help="check every hidden three-column trigger"
    )
    # Illustrative example chosen after inspection to show a second withdrawal.
    report = all_hidden() if parser.parse_args().all else trial((0, 1, 5), "010", 0)
    print(json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True))
