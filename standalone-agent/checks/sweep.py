"""Repeatable differential audit. Stop at the first discrepancy and print the input."""

from __future__ import annotations

import argparse
import json
from collections import Counter
from itertools import combinations, islice

from decision_agent import Planner, Problem, Session

from .certificate import check, equal, optimal
from .games import binary_games, mixed_games, ordered_costs, ordered_first, ordered_game
from .oracle import Data, History, Oracle

Stats = Counter[str]


def cross_check(raw: Data, stats: Stats, costs: tuple[int, ...] | None = None) -> None:
    problem = Problem.read(raw)
    oracle = Oracle(raw)
    start = oracle.start
    plan = Planner(problem)
    solved = plan.solve()
    report = Session(problem).decide(proof=True)
    check(raw, report)
    stats["certificates"] += 1
    stats["states"] += len(solved.graph)
    stats["transitions"] += solved.transitions
    stats["largest_graph"] = max(stats["largest_graph"], len(solved.graph))

    # Reuse the same exact graph but redo every bounded decision with a different oracle.
    first_win: int | None = None
    choice: str | None = None
    for budget in range(9):
        decision = solved.report(problem.start, budget)
        acceptable = oracle.first(start, budget)
        equal(decision["feasible"], acceptable, f"all first moves at b={budget}")
        if costs is not None:
            equal(acceptable, ordered_first(costs, budget), "aligned intervals")
            stats["interval_checks"] += 1
        if first_win is None and (acceptable or oracle.done(start)):
            first_win = budget
            choice = optimal([a for a in raw["actions"] if a["id"] in acceptable])
        equal(decision["choice"], choice, f"selected at b={budget}")
        if first_win is not None:
            equal(decision["minimum"], first_win, "first winning budget")
            equal(decision["slack"], budget - first_win, "margin")
            equal(decision["status"], "act" if choice else "deliver", "can finish")
        elif decision["status"] not in ("over_budget", "no_strategy"):
            raise ValueError(f"accepted a losing initial history at budget {budget}")
        stats["budgets"] += 1
        stats["first_move_checks"] += len(raw["actions"])
        stats[decision["status"]] += 1
        if len(acceptable) > 1:
            stats["multiple_feasible"] += 1

    # Run the actual controller again for every visible history at the tightest budget.
    # The world set belongs to the oracle. The session sees only the returned labels.
    if first_win is not None and first_win > 0:
        stats["walked_tasks"] += 1
        tight = Problem.read({**raw, "budget": first_win})
        _walk(tight, oracle, stats)

    if len(problem.start.cases) <= 5 and costs is None:
        # Compute bad sets directly, without relying on monotone pruning.
        allowance = raw["budget"] or 1
        observed = plan.observation_need(problem.start, allowance, 1)
        failing = []
        cases = sorted(raw["cases"])
        for n in range(1, len(cases) + 1):
            for subset in combinations(cases, n):
                sub = oracle.history(list(subset), raw.get("initial", []))
                if not oracle.winning(sub, allowance - 1):
                    failing.append(set(subset))
        expected = [sorted(g) for g in failing if not any(h < g for h in failing)]
        equal(observed["minimal_blockers"], expected, "minimal unsolved subsets")
        # Test both sides of every split. This also rejects non-separating examples.
        examples = []
        for n in range(1, len(cases)):
            for subset in combinations(cases, n):
                other = sorted(set(cases) - set(subset))
                if set(subset) not in failing and set(other) not in failing:
                    examples.append([list(subset), other])
        actual = observed["binary_example"]
        if (examples and actual not in examples) or (not examples and actual is not None):
            raise ValueError(f"invalid proposed observation {actual!r}")
        stats["observation_checks"] += 1


def _walk(problem: Problem, oracle: Oracle, stats: Stats) -> None:
    prices = {a["id"]: a["cost"] for a in oracle.problem["actions"]}
    goals = {g["id"]: Oracle({**oracle.problem, "goals": [g]}) for g in oracle.problem["goals"]}
    queue: list[tuple[History, list[tuple[str, str]], int]] = [(oracle.start, [], problem.budget)]
    while queue:
        world, trace, remaining = queue.pop()
        run = Session(problem)
        for i, (chosen, label) in enumerate(trace):
            run.begin(str(i), chosen)
            run.receive(str(i), problem.scope, label)
        answer = run.decide()
        equal(answer["budget"]["available"], remaining, "replayed balance")
        equal(oracle.history(answer["cases"], answer["facts"]), world, "replayed evidence")
        stats["session_prefixes"] += 1
        for key, judge in goals.items():
            equal(answer["goals"][key]["met"], judge.done(world), f"current goal {key}")
        acceptable = oracle.first(world, remaining)
        equal(answer["feasible"], acceptable, "all continuations")
        if oracle.done(world):
            equal(answer["status"], "deliver", "must deliver")
            equal(answer["minimum"], 0, "nothing left")
            equal(answer["choice"], None, "must stop")
            stats["terminal_histories"] += 1
            continue
        if not acceptable:
            raise ValueError("no winning continuation")
        equal(answer["status"], "act", "route broke")
        # A cheap outcome can leave slack. Recheck optimality here as well as safety.
        least = next(b for b in range(1, remaining + 1) if oracle.winning(world, b))
        cheapest = oracle.first(world, least)
        move = answer["choice"]
        best = optimal([a for a in oracle.problem["actions"] if a["id"] in cheapest])
        equal(move, best, "current choice")
        equal(answer["minimum"], least, "remaining minimum")
        equal(answer["slack"], remaining - least, "remaining margin")
        if least < remaining:
            stats["prefixes_with_slack"] += 1
        for label, child in oracle.moves(world)[move].items():
            queue.append((child, trace + [(move, label)], remaining - prices[move]))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seed", type=int, default=20261226)
    parser.add_argument("--mixed", type=int, default=1000)
    parser.add_argument("--limit", type=int, help="max tasks per family for a smoke run")
    parser.add_argument("--family", choices=["all", "binary", "ordered", "mixed"], default="all")
    args = parser.parse_args()
    if args.mixed <= 0 or (args.limit is not None and args.limit <= 0):
        parser.error("counts must be positive")
    families = {
        "binary": ((raw, None) for raw in binary_games()),
        "ordered": ((ordered_game(costs), costs) for costs in ordered_costs()),
        "mixed": ((raw, None) for raw in mixed_games(args.seed, args.mixed)),
    }
    print(json.dumps(vars(args), sort_keys=True), flush=True)
    for family, problems in families.items():
        if args.family not in ("all", family):
            continue
        counts: Stats = Counter()
        for index, (raw, weights) in enumerate(islice(problems, args.limit)):
            try:
                cross_check(raw, counts, weights)
            except Exception:
                print(f"failure in {family} at zero-based index {index}, seed {args.seed}")
                print(json.dumps(raw, ensure_ascii=False))
                raise
        print(json.dumps({family: dict(counts)}, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
