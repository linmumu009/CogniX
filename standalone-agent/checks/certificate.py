"""Check a fresh decision without importing the implementation.

With positive costs, a finite value must descend to delivery. An infinite value
requires an adversarial successor in the losing region for *each* available move.
This checks closure as well as the cost, so omitting one unpleasant label fails.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

from .oracle import Data, Oracle


def equal(actual: Any, expected: Any, where: str) -> None:
    if type(actual) is not type(expected) or actual != expected:
        raise ValueError(f"{where}: got {actual!r}, expected {expected!r}")


def optimal(eligible: list[Data]) -> str | None:
    if not eligible:
        return None
    # Remove strict supersets of equally cheap alternatives, then use comparable waits.
    kept = []
    for option in eligible:
        access = set(option["permissions"])
        if any(
            access.issuperset(a["permissions"]) and len(access) > len(a["permissions"])
            for a in eligible
        ):
            continue
        kept.append(option)
    if all("wait" in a for a in kept):
        kept.sort(key=lambda a: a["wait"])
    return str(kept[0]["id"])


def check(problem: Data, report: Data) -> None:
    oracle = Oracle(problem)
    graph = report["certificate"]
    budget = problem["budget"]
    equal(report["scope"], problem["scope"], "scope")
    equal(report["revision"], 1, "revision")
    equal(report["attempts"], {}, "fresh attempts")
    equal(report["pending"], None, "pending")
    equal(report["proposer"], None, "fresh proposer")
    equal(report["supports"], {f: [] for f in problem.get("initial", [])}, "initial support")
    equal(
        report["budget"],
        {"limit": budget, "spent": 0, "reserved": 0, "available": budget},
        "budget",
    )
    equal(report["permissions"], sorted(problem["permissions"]), "permissions")
    equal(report["trusted"], sorted(problem["trusted"]), "sources")
    if not isinstance(graph, list) or not graph:
        raise ValueError("missing graph")
    histories = [oracle.history(row["cases"], row["facts"]) for row in graph]
    equal(histories[0], oracle.start, "wrong initial history")
    equal(len(set(histories)), len(graph), "duplicate history")
    equal(report["cases"], graph[0]["cases"], "initial cases")
    equal(report["facts"], graph[0]["facts"], "initial facts")
    equal(set(report["goals"]), {g["id"] for g in problem["goals"]}, "active goals")
    for goal in problem["goals"]:
        actual = report["goals"][goal["id"]]
        single = Oracle({**problem, "goals": [goal]})
        equal(actual["met"], single.done(single.start), goal["id"])
        positives = {k: v for k, v in goal.items() if k != "against"}
        positive = Oracle({**problem, "goals": [positives]}).done(single.start)
        counter = [
            sorted(group)
            for group in goal.get("against", [])
            if all(f in report["facts"] for f in group)
        ]
        verdict = {
            (True, True): "disputed",
            (True, False): "supported",
            (False, True): "refuted",
            (False, False): "unknown",
        }[positive, bool(counter)]
        equal(actual["judgment"], verdict, "evidence verdict")
        equal(actual["counterevidence"], counter, "contrary evidence")
        if "evidence" in goal:
            proofs = [
                sorted(group)
                for group in goal["evidence"]
                if all(f in report["facts"] for f in group)
            ]
            equal(actual["supports"], proofs, "positive evidence")
            missing = [
                sorted(f for f in group if f not in report["facts"]) for group in goal["evidence"]
            ]
            equal(actual.get("missing_any_of"), None if proofs else missing, "missing evidence")
        if goal.get("identify") or "answers" in goal:
            answers = {goal.get("answers", {}).get(case, case) for case, _ in oracle.start}
            equal(actual["answer"], next(iter(answers)) if len(answers) == 1 else None, "answer")

    edge_count = 0
    visited = set()
    pending = [0]
    while pending:
        index = pending.pop()
        if index in visited:
            continue
        visited.add(index)
        row = graph[index]
        world = histories[index]
        equal(row["cases"], [c for c, _ in world], "canonical cases")
        equal(row["facts"], list(world[0][1]), "canonical facts")
        value = row["value"]
        if value is not None and (type(value) is not int or value < 0):
            raise ValueError(f"bad value at {index}")
        if oracle.done(world):
            equal((row["edges"], value, row["optimal"]), ({}, 0, None), "delivery")
            continue
        moves = oracle.moves(world)
        equal(set(row["edges"]), set(moves), f"action set at {index}")
        totals: dict[str, int | None] = {}
        for act in problem["actions"]:
            key = act["id"]
            if key not in moves:
                continue
            branches = row["edges"][key]
            equal(set(branches), set(moves[key]), f"labels at {index}/{key}")
            edge_count += len(branches)
            costs = []
            for label, child in branches.items():
                if type(child) is not int or not 0 <= child < len(graph):
                    raise ValueError(f"bad target {child}")
                equal(histories[child], moves[key][label], f"successor of {index}/{key}/{label}")
                pending.append(child)
                costs.append(graph[child]["value"])
            totals[key] = None if None in costs else act["cost"] + max(costs)
        least = min((v for v in totals.values() if v is not None), default=None)
        equal(value, least, f"minimum at {index}")
        best = optimal(
            [a for a in problem["actions"] if least is not None and totals.get(a["id"]) == least]
        )
        equal(row["optimal"], best, f"optimal action at {index}")
        if index == 0:
            _check_options(problem, report, graph, totals)
    equal(len(visited), len(graph), "unreachable rows")
    equal(report["search"], {"states": len(graph), "transitions": edge_count}, "search size")
    minimum = graph[0]["value"]
    if minimum == 0:
        status = "deliver"
        equal(report["feasible"], [], "complete")
        equal(report["options"], {}, "complete")
    elif minimum is None:
        status = "no_strategy"
    elif minimum > budget:
        status = "over_budget"
    else:
        status = "act"
    equal(report["status"], status, "status")
    equal(report["minimum"], minimum, "minimum")
    equal(report["slack"], None if minimum is None else budget - minimum, "slack")
    equal(report["choice"], graph[0]["optimal"] if status == "act" else None, "choice")


def _check_options(
    problem: Data, report: Data, graph: list[Data], totals: dict[str, int | None]
) -> None:
    budget = problem["budget"]
    equal(set(report["options"]), {a["id"] for a in problem["actions"]}, "proposals")
    feasible = []
    goals = {g["id"]: Oracle({**problem, "goals": [g]}) for g in problem["goals"]}
    for action in problem["actions"]:
        key = action["id"]
        option = report["options"][key]
        equal(option["cost"], action["cost"], key)
        if key not in totals:
            equal(option["status"], "blocked", key)
            required = set(action.get("requires", []))
            for fact, cases in action.get("needs_if", {}).items():
                if any(case in cases for case in report["cases"]):
                    required.add(fact)
            reasons = {
                "permissions": sorted(
                    p for p in action["permissions"] if p not in problem["permissions"]
                ),
                "unverified": sorted(s for s in action["sources"] if s not in problem["trusted"]),
                "missing": sorted(f for f in required if f not in report["facts"]),
                "present": sorted(f for f in action.get("unless", []) if f in report["facts"]),
            }
            equal(option["because"], {k: v for k, v in reasons.items() if v}, f"{key} reasons")
            continue
        total = totals[key]
        equal(option["minimum"], total, key)
        branches = graph[0]["edges"][key]
        equal(set(option["outcomes"]), set(branches), key)
        for label, child in branches.items():
            out = option["outcomes"][label]
            for field in ("cases", "facts"):
                equal(out[field], graph[child][field], f"{key}/{label}")
            after = Oracle.history(out["cases"], out["facts"])
            equal(
                out["met"], [g for g, judge in goals.items() if judge.done(after)], f"{key} goals"
            )
            equal(out["needed"], graph[child]["value"], key)
            equal(out["available"], budget - action["cost"], key)
            fits = (
                graph[child]["value"] is not None
                and graph[child]["value"] + action["cost"] <= budget
            )
            equal(out["can_continue"], fits, key)
            equal(out["next"], graph[child]["optimal"] if fits else None, key)
        if total is not None:
            equal(option["slack"], budget - total, key)
        if total is not None and total <= budget:
            feasible.append(key)
            equal(option["status"], "feasible", key)
        else:
            witness = graph[branches[option["witness"]]]["value"]
            equal(option["status"], "no_strategy" if total is None else "over_budget", key)
            equal(
                witness, None if total is None else total - action["cost"], f"{key} counterexample"
            )
    equal(report["feasible"], feasible, "feasible first moves")


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: python -m checks.certificate PROBLEM PROOF  (use - for stdin)")
        return 2
    try:
        problem = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8-sig"))
        source = (
            sys.stdin.buffer.read().decode("utf-8-sig")
            if sys.argv[2] == "-"
            else Path(sys.argv[2]).read_text(encoding="utf-8-sig")
        )
        report = json.loads(source)
        check(problem, report)
    except (OSError, ValueError, KeyError, TypeError, IndexError, RecursionError) as exc:
        print(f"REJECT: {exc}", file=sys.stderr)
        return 1
    print(f"OK: {len(report['certificate'])} states. Decision {report['status']}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
