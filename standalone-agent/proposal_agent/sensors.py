"""Unlabelled numeric log fields. A model invents the predicate, not the truth table."""

from __future__ import annotations

from dataclasses import replace
from itertools import permutations
from random import Random

from copy_agent.files import Data, contained, record, require, stamp

from .experiment import NoPlan, propose
from .ledger import Ledger, save
from .pipeline import Layout, Material, Predicate, complete, conflict, first, inspect, need
from .rules import Rows


def layout_for(seed: int, count: int) -> Layout:
    price = 2 if count == 5 else 1
    return Layout(
        seed,
        count,
        Random(seed).randrange(2, count),
        (1 if count == 3 else 2) * price,
        True,
        price,
        price,
    )


def material(layout: Layout, version: int) -> list[Rows]:
    """Hide the qualified log columns. Retain two possible reports per stage.
    Version changes before the model is queried. Never tailor it to an answer.
    """
    rng = Random(f"material/{layout.seed}/{layout.count}/{version}")
    width = 3 if layout.count == 3 else 4
    tests = [
        Predicate(op, x, y)
        for op in range(1, 4)
        for x, y in permutations(range(1, width + 1), 2)
        if op == 2 or x < y
    ]
    op = 1 + (layout.count - 3 + version) % 3
    target = rng.choice([test for test in tests if test.operation == op])
    for _ in range(1000):
        rows: list[Rows] = []
        for stage in range(1, layout.count + 1):
            variants: Rows = []
            while len(variants) < 2:
                row = [rng.randrange(1, 7) for _ in range(width)]
                if target.evaluate(row) == (stage == layout.slow) and row not in variants:
                    variants.append(row)
            rows.append(variants)

        # Generation constraints use the intended binary separation only.
        def matches(test: Predicate) -> bool:
            bits = [{test.evaluate(r) for r in vs} for vs in rows]
            return all(
                bits[layout.slow - 1].isdisjoint(vals)
                for i, vals in enumerate(bits, 1)
                if i != layout.slow
            )

        if sum(matches(test) for test in tests) == 1:
            return rows
    raise ValueError("could not calibrate log")


def frozen_material(seed: int, n: int) -> str:
    layout = layout_for(seed, n)
    return stamp([vars(layout), material(layout, 0), material(layout, 1)])


def spend(book: Ledger, label: str, layout: Layout, item: Material) -> Data:
    """Charge the independently chosen first action and read the actual row
    from a separate local record. The rest of the policy is tested exhaustively.
    """
    decision = first(layout, item)
    require(decision["tag"] == "proposed", "没有获准的新读法")
    scope = stamp([layout.names(), label, item.rows])
    path = contained(book.root, book.root / "evidence" / (label + "-field.json"))
    if not path.exists():
        rng = Random(f"actual/{scope}")
        row = rng.choice(rng.choice(item.rows))
        save(book.root, path, {"scope": scope, "row": row})
    book.note(
        label + "-debit",
        action=decision["action"],
        predicate=item.rule.describe(),
        scope_id=scope,
        cost=item.price,
    )
    source = record(book.root, path)
    row = source["row"]
    require(source["scope"] == scope and row in sum(item.rows, []), "日志范围已变化")
    bit = item.rule.evaluate(row)
    left = [i for i, values in enumerate(item.results(), 1) if bit in values]
    book.note(label + "-paid-reading", scope_id=scope, bit=bit, remaining=left)
    return {"spent": item.price, "bit": bit, "remaining": left, "action": decision["action"]}


def sensors(book: Ledger, key: str, n: int, seed: int) -> Data:
    layout = layout_for(seed, n)
    blockers = need(layout)
    prior: Rows = []
    audit: list[Data] = []
    base = first(layout)
    require(base["status"] == "over_budget", "现有操作已足够，不应再询问")
    for version in (0, 1):
        label = f"{key}-v{version+1}"
        rows = material(layout, version)
        data: Data = {"rows": rows, "separate": blockers}
        witness = []
        if prior:
            rule = Predicate.parse(prior[-1], len(rows[0][0]))
            stale = Material(rows, rule, layout.sensor_price)
            witness = conflict(rows, rule, blockers)
            require(witness and first(layout, stale)["status"] == "over_budget", "旧读法仍可用")
            book.note(label + "-withdrawal", old=prior[-1], witness=witness)
            data.update(prior=prior, rejection=[6, *witness])
        try:
            sensor = propose(
                book, label, "sensor", data, lambda answer: inspect(layout, rows, blockers, answer)
            )
        except NoPlan as err:
            return {"id": key, "status": str(err), "versions": audit}
        proof = complete(layout, sensor)
        require(
            proof["first"] == [layout.names()[-4]] and proof["worst"] <= layout.budget,
            "新观察没有保证可行的后续",
        )
        # Four negative controls. Same name, but no authority, no trust,
        # a higher cost or an overlapping reading cannot inherit acceptance.
        overlap = [[*group, [0] * len(rows[0][0])] for group in rows]
        for broken in (
            replace(sensor, allowed=False),
            replace(sensor, trusted=False),
            replace(sensor, price=sensor.price + 1),
            replace(sensor, rows=overlap),
        ):
            require(first(layout, broken)["status"] == "over_budget", "错误采用了失效观察")
        paid = spend(book, label, layout, sensor)
        prior.append(sensor.rule.describe())
        audit.append(
            {
                "version": version + 1,
                "predicate": prior[-1],
                "counterexample": witness,
                "controls": 4,
                "coverage": proof,
                "first_charge": paid,
            }
        )
    return {
        "id": key,
        "status": "passed",
        "positions": n,
        "blockers": blockers,
        "budget": layout.budget,
        "without_sensor": base,
        "versions": audit,
    }
