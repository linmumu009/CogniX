"""Synthesize legal experiments from incompatible predictions, then price the whole policy."""

from __future__ import annotations

from functools import lru_cache
from itertools import combinations, product

from decision_agent import Limits, Planner, Problem
from decision_agent.model import fields, integer, names
from decision_agent.planner import LimitExceeded

from .records import Data, bits, check, columns, shrink

Atom = tuple[int, str, int]
Expression = tuple[Atom, ...]
Rules = dict[str, Expression]


@lru_cache(maxsize=5)
def vocabulary(width: int) -> tuple[tuple[str, ...], Rules]:
    """Bit strings make same-parity and equality identical. Quotient by behavior."""
    domain = tuple("".join(x) for x in product("01", repeat=width))
    terms: Rules = {}
    for i, j in combinations(range(width), 2):
        for left, op, right in ((i, "=", j), (i, "<", j), (j, "<", i)):
            values = "".join(
                "1" if (x[left] == x[right] if op == "=" else x[left] < x[right]) else "0"
                for x in domain
            )
            terms[values] = ((left, op, right),)
    rules = dict(terms)
    for a, b in combinations(terms, 2):
        mask = "".join(min(x, y) for x, y in zip(a, b))
        rules.setdefault(mask, terms[a] + terms[b])
    return domain, rules


def compatible(rows: list[str], rules: Rules, seen: dict[str, int]) -> list[str]:
    tests = [(int(x, 2), str(seen[x])) for x in rows]
    return [mask for mask in rules if all(mask[i] == y for i, y in tests)]


def read_seen(raw: Data, width: int) -> dict[str, int]:
    check(isinstance(raw, dict), "seen 应将输入映射到独立读数")
    for x, y in raw.items():
        bits(x, width)
        check(type(y) is int and y in (0, 1), "读数必须为整数 0 或 1")
    return dict(sorted(raw.items()))


def branches(x: str, masks: list[str]) -> dict[str, list[str]]:
    return {bit: [m for m in masks if m[int(x, 2)] == bit] for bit in "01"}


def probe(
    raw: Data,
    given: dict[str, int],
    left: int,
    *,
    limits: Limits = Limits(states=5000, transitions=80_000),
) -> Data:
    fields(raw, "probe", "scope task fields premise seen budget", "targets blocked prices")
    keys = columns(raw["fields"], 6, 2)
    width = len(keys)
    domain, rules = vocabulary(width)
    seen = read_seen(given, width)
    closed = raw["premise"] == "comparisons+and"
    check(closed or raw["premise"] == "open", "必须明确比较规则是否有覆盖保证")
    targets = sorted(names(raw.get("targets", list(domain)), "targets", allow_empty=False))
    blocked = names(raw.get("blocked", []), "blocked")
    prices = raw.get("prices", {})
    check(isinstance(prices, dict), "prices 应为价格表")
    for x in [*targets, *blocked, *prices]:
        bits(x, width)
    for fee in prices.values():
        integer(fee, "price", 1)

    def price(x: str) -> int:
        return prices.get(x, 1)

    def answer(mask: str) -> dict[str, int]:
        return {x: int(mask[int(x, 2)]) for x in targets}

    def describe(mask: str) -> list[list[str]]:
        return [[keys[i], op, keys[j]] for i, op, j in rules[mask]]

    old: Rules = {m: term for m, term in rules.items() if len(term) == 1}
    fits = compatible(list(seen), rules, seen)
    prior = [m for m in fits if m in old]
    info: Data = {"premise": raw["premise"], "single": len(prior), "expanded": len(fits)}
    if not prior:
        info["refutation"] = shrink(list(seen), lambda rows: not compatible(rows, old, seen))
    if not closed:
        # On an unconstrained table, each unknown target can vary independently.
        missing = [x for x in targets if x not in seen]
        if not missing:
            return {
                **info,
                "status": "settled",
                "minimum": 0,
                "answer": {x: seen[x] for x in targets},
            }
        denied = sorted(blocked.intersection(missing))
        if denied:
            return {
                **info,
                "status": "blocked",
                "minimum": None,
                "research": {"target": denied[0], "text": "没有覆盖保证，如何独立确认这个禁读输入？"},
            }
        cost = sum(map(price, missing))
        if cost > left:
            return {
                **info,
                "status": "over_budget",
                "minimum": cost,
                "short": cost - left,
                "research": {
                    "target": missing[0],
                    "text": "缺少覆盖保证，需要哪些目标的直接读数？",
                    "required": missing,
                },
            }
        x = min(missing, key=lambda t: (price(t), t))
        return {
            **info,
            "status": "ask",
            "minimum": cost,
            "question": {
                "input": x,
                "cost": price(x),
                "text": f"当前材料不能约束 {x}，它的实测结果是什么？",
                "branches": {
                    bit: {"fixes": {x: int(bit)}, "remaining_cost": cost - price(x)} for bit in "01"
                },
            },
        }

    if not fits:
        return {
            **info,
            "status": "conflict",
            "research": {
                "records": shrink(list(seen), lambda rows: not compatible(rows, rules, seen)),
                "text": "这些记录不能同时由声明的规律解释。哪项读数或覆盖前提需要复查？",
            },
        }

    outputs = {m: "".join(m[int(x, 2)] for x in targets) for m in fits}
    if len(set(outputs.values())) == 1:
        return {**info, "status": "settled", "minimum": 0, "answer": answer(fits[0])}

    def witness(a: str, b: str) -> Data:
        target = next(x for x in targets if a[int(x, 2)] != b[int(x, 2)])
        return {
            "target": target,
            "alternatives": [describe(a), describe(b)],
            "predictions": [int(m[int(target, 2)]) for m in (a, b)],
            "separating": [x for i, x in enumerate(domain) if a[i] != b[i]],
        }

    # Merge equivalent experiments only after checking permission and cost.
    # An inversion of both labels preserves the partition.
    useful: dict[str, dict[str, list[str]]] = {}
    splits = set()
    for x in sorted(set(domain) - seen.keys() - blocked, key=lambda t: (price(t), t)):
        parts = branches(x, fits)
        signature = tuple(parts[fits[0][int(x, 2)]])
        if all(parts.values()) and signature not in splits:
            useful[x] = parts
            splits.add(signature)
    shadow: dict[tuple[str, ...], str] = {}
    for m in fits:
        signature = tuple(m[int(x, 2)] for x in useful)
        a = shadow.setdefault(signature, m)
        if outputs[a] != outputs[m]:
            return {
                **info,
                "status": "blocked",
                "minimum": None,
                "research": {**witness(a, m), "text": "所有获准输入都无法区分这两种解释，还能取得哪项证据？"},
            }

    def unresolved(reason: str) -> Data:
        # A concrete disagreement is still useful when we cannot certify
        # which experiment, if any, fits the whole remaining budget.
        a = fits[0]
        b = next(m for m in fits if outputs[a] != outputs[m])
        gap = witness(a, b)
        return {
            **info,
            "status": "unknown",
            "reason": reason,
            "research": {
                **gap,
                "permitted": [x for x in gap["separating"] if x not in blocked],
                "text": "目标上仍有分歧。哪种获准观察可在预算内解决它和其余分歧？",
            },
        }

    # Only surviving public predictions enter the existing stage-one planner.
    # The actual response and the evaluator are outside the problem.
    if len(fits) > 64:
        return unresolved("candidates")
    problem = Problem.read(
        {
            "scope": raw["scope"],
            "budget": left,
            "cases": fits,
            "permissions": ["read"],
            "trusted": ["measurement"],
            "goals": [{"id": "target", "answers": outputs}],
            "actions": [
                {
                    "id": x,
                    "kind": "observe",
                    "cost": price(x),
                    "permissions": ["read"],
                    "sources": ["measurement"],
                    "outcomes": [{"label": bit, "cases": ms} for bit, ms in parts.items()],
                }
                for x, parts in useful.items()
            ],
        }
    )
    try:
        solution = Planner(problem, limits).solve()
    except LimitExceeded as e:
        return unresolved(str(e))

    def values(state) -> Data:
        fee = solution.values[state]
        if not fee:
            return {"remaining_cost": 0, "answer": answer(min(state.cases))}
        action = solution.best(state)
        assert action is not None
        return {"remaining_cost": fee, "next": action.id}

    start = problem.start
    best = solution.best(start)
    assert best is not None
    x = best.id
    cost = solution.values[start]
    lhs, rhs = useful[x].values()
    a, b = next((l, r) for l in lhs for r in rhs if outputs[l] != outputs[r])
    question = {
        **witness(a, b),
        "input": x,
        "cost": price(x),
        "branches": {bit: values(s) for bit, s in best.next_states(start).items()},
        "text": f"把{'、'.join(keys)}依次设为 {x}，实际输出为 0 还是 1？",
    }
    if cost > left:
        return {
            **info,
            "status": "over_budget",
            "minimum": cost,
            "short": cost - left,
            "research": question,
        }
    return {**info, "status": "ask", "minimum": cost, "question": question}
