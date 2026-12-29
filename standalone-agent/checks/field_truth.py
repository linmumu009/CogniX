"""Independent reconstruction of price, receipt and repair criteria."""

from __future__ import annotations

import json
from functools import cache
from itertools import permutations, product
from typing import Any

from comparison.domain import correction, fixture
from comparison.fixed import menu, scenario
from copy_agent.files import Data, identity
from proposal_agent.bench import Keys

from .study_audit import check, numbering

Numbers = list[int]


def legal(values: Any, g: int, o: int, width: int, old: bool) -> bool:
    return (
        type(values) is list
        and len(values) == g + o
        and all(
            type(x) is int and 1 <= abs(x) <= width and (x > 0 or (not old and i >= g))
            for i, x in enumerate(values)
        )
        and len({abs(x) for x in values}) == len(values)
    )


def keys(items: Numbers, g: int) -> Keys:
    return tuple(items[:g]), tuple(items[g:])


def change(card: Data, old: Numbers) -> Numbers:
    n, x = card["edit"]
    if n == 1:
        return old[card["shape"][0] :]
    if n == 4:
        return [x] + old
    check(n == 3, "unrecognized edit")
    return old[:-1] + [-old[-1]]


def plans(card: Data) -> list[Numbers]:
    g, o = card["shape"]
    index = range(1, len(card["rows"][0]) + 1)
    return [
        list(c)
        for c in permutations(index, g + o)
        if numbering(card["rows"], (c[:g], c[g:])) == card["seen"]
    ]


def objection(card: Data, plan: Any, valid: list[Numbers]) -> int:
    if type(plan) is not list or len(plan) != 4:
        return 1
    a, b, table, patch = plan
    g, o = card["shape"]
    n = len(card["rows"][0])
    target = {1: (0, o), 3: (g, o), 4: (1, o)}[card["edit"][0]]
    if not (
        legal(a, g, o, n, True)
        and legal(b, g, o, n, True)
        and legal(patch, *target, n, False)
        and type(table) is list
        and 2 <= len(table) <= 5
        and all(
            type(v) is list and len(v) == n and all(type(k) is int and 0 <= k <= 9 for k in v)
            for v in table
        )
    ):
        return 1
    if a == b or a not in valid or b not in valid:
        return 2
    if change(card, a) != patch:
        return 4
    if len({tuple(numbering(table, keys(k, g))) for k in valid}) != len(valid):
        return 3
    return 0


def as_list(k: Keys) -> Numbers:
    return [*k[0], *k[1]]


def witness(first: Numbers, read: Numbers) -> Numbers:
    for i, (x, y) in enumerate(zip(first, read, strict=True), 1):
        if x != y:
            return [i, x, y]
    return [0, 0, 0]


def can_pay(row: Data) -> None:
    """Check the optimum by backward interval splitting and optional observation.
    Extra reading outcomes may overlap. Repeating one cannot force progress.
    """
    layout, signal = scenario(row["seed"], row["type"])
    n = layout.count
    extra = menu(layout, signal)
    check(row["n"] == n and row["budget"] == layout.budget, "changed fixed case")

    @cache
    def value(left: tuple[int, ...], ready: bool = False) -> int:
        if len(left) == 1 or not layout.locate:
            return 2 + (layout.setup if not ready and layout.slow in left else 0)
        costs = costs_at(left, ready)
        return min(costs.values())

    def costs_at(left: tuple[int, ...], ready: bool = False) -> dict[int, int]:
        candidates = {}
        for i in range(1, n):
            before = tuple(j for j in left if j <= i)
            after = tuple(j for j in left if j > i)
            if before and after:
                candidates[i] = layout.read_price + max(value(before, ready), value(after, ready))
        if signal.allowed and signal.trusted:
            arms = [
                tuple(j for j in left if bit in {a == b for a, b in signal.rows[j - 1]})
                for bit in (True, False)
            ]
            if left not in arms:
                candidates[n] = signal.price + max(value(a, ready) for a in arms)
        return candidates

    full = tuple(range(1, n + 1))
    minimum = value(full)
    check(
        row["minimum"] == minimum and len(extra) == n - 1 + int(signal.allowed and signal.trusted),
        "wrong oracle",
    )
    for name in ("agent", "specialist", "greedy"):
        d = row[name]
        check(type(d["us"]) is int and d["us"] >= 0, "invalid decision timer")
        check(d["worst"] >= minimum and d["gap"] == max(0, d["worst"] - layout.budget), "wrong gap")
        if d["worst"] > layout.budget:
            check(d["choice"] is None, "overspent")
        elif d["choice"] == n + 1:
            # Preparing early is allowed, but commits to its cost in all worlds.
            check(d["worst"] >= layout.setup + value(full, True), "missing setup")
        else:
            check(
                layout.locate and costs_at(full)[d["choice"]] <= d["worst"],
                "infeasible first action",
            )


def final_error(card: Data, final: Any, correct: list[Any]) -> int:
    if type(final) is not list or len(final) != 3:
        return 1
    proof, old, patch = final
    g, o = card["shape"]
    width = len(card["rows"][0])
    target = {1: (0, o), 3: (g, o), 4: (1, o)}[card["edit"][0]]
    if not (
        type(proof) is list
        and len(proof) == 3
        and all(type(n) is int and 0 <= n <= 99 for n in proof)
        and legal(old, g, o, width, True)
        and legal(patch, *target, width, False)
    ):
        return 1
    if final[:2] != correct[:2]:
        return 5
    return 0 if patch == correct[-1] else 4


def audit_repair(case: Data, row: Data, plan: Any) -> None:
    task = fixture(case["seed"], case["family"])
    card = task.card
    world = task.arms[case["side"]]
    valid = plans(card)
    check(
        len(valid) == 2 and sorted(valid) == sorted(as_list(w.before) for w in task.arms),
        "bad ambiguity",
    )
    check(
        task.seal() == case["seal"]
        and change(card, as_list(world.before)) == as_list(world.target),
        "changed target",
    )
    paid = False
    refused = []
    history = row["history"] if row["arm"] != "simple" else []
    for proposal, receipt in history:
        idea = json.loads(proposal)
        issue = objection(card, idea, valid)
        if issue == 1 or (row["arm"] == "checked" and issue):
            check(
                not paid and receipt == {"reason": issue, "objection": correction(issue)},
                "wrong refusal",
            )
            refused.append(issue)
        else:
            check(not paid and idea == plan and "actual" in receipt, "wrong experiment")
            paid = True
    check(refused == row["reasons"], "lost rejection")
    check(
        row["readings"] == int(plan is not None) and (row["arm"] == "simple" or bool(plan) == paid),
        "measurement accounting",
    )
    check(row["attempts"] == len(refused) + row["readings"] <= 2, "attempt count")
    rejected = 0
    discrepancy = []
    if plan is not None:
        a, b, table, _ = plan
        check(objection(card, plan, valid) != 1, "illegal experiment")
        expected = [numbering(table, keys(k, card["shape"][0])) for k in (a, b)]
        read = numbering(table, world.before)
        if history:
            check(history[-1][1] == {"actual": read, "forecasts": expected}, "measurement drift")
        discrepancy = witness(expected[0], read)
        correct = [discrepancy, as_list(world.before), as_list(world.target)]
        if row["final"] is not None:
            rejected = objection(card, plan, valid) or final_error(card, row["final"], correct)
    passes = plan is not None and row["final"] is not None and not rejected
    check(type(row["verified"]) is bool, "ambiguous result")
    if rejected and row["status"] != "timeout":
        check(row["status"] == f"invalid_{rejected}", "wrong failing step")
    if row["status"].startswith("invalid_"):
        check(rejected, "invented rejection")
    if row["status"] == "no_measurement":
        check(not paid and row["readings"] == 0, "unreported experiment")
    if row["status"] == "rejected":
        check(len(refused) == 2 and plan is None, "missing objections")
    check((row["status"] == "delivered") == row["verified"], "false delivery flag")
    check((row["copy"] is not None) == row["verified"], "missing or extraneous copy")
    if not row["verified"]:
        check(not passes or row["status"] == "timeout", "lost valid delivery")
        check(
            not {"checked_pairs", "witness", "records"}.intersection(row),
            "failed row claims effects",
        )
        return
    check(passes and row["witness"] == discrepancy, "wrong approved repair")
    check(bool(discrepancy[0]) == (plan[-1] != row["final"][-1]), "gratuitous change or stale plan")
    width = len(card["rows"][0])
    check(row["checked_pairs"] == 4**width, "missing pair tests")
    count = sum(map(len, world.batches))
    copy = row["copy"]
    check(
        row["records"] == count and copy["pages"] == count + 4 and copy["links"] == 2 * count + 6,
        "bad book",
    )
    check(
        (copy["operations"], copy["applications"], copy["delivery_count"]) == (6, 1, 1),
        "bad effect count",
    )
    output = world.expected()
    original = world.original()
    check(
        copy["path"] == "copies/book/review/live/pages/索引.md"
        and copy["digest"] == identity(output)
        and copy["count_basis"] == "000004"
        and set(output) == set(original)
        and copy["edits"] == sum(original[k] != v for k, v in output.items()),
        "wrong content or edit count",
    )
    check(
        set(copy)
        == {
            "path",
            "digest",
            "count_basis",
            "pages",
            "links",
            "edits",
            "operations",
            "applications",
            "delivery_count",
        },
        "extra copy fields",
    )
    # Replace the live pairwise rank function with group-by and stable passes.
    target = keys(row["final"][-1], len(world.target[0]))
    for sample in world.batches:
        check(numbering(sample, target) == world.grade(sample), "wrong hidden labels")
    for bits in product((0, 1), repeat=width * 2):
        pair = [list(bits[:width]), list(bits[width:])]
        check(numbering(pair, target) == world.grade(pair), "wrong rank")
