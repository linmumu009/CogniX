"""Run the subject only on public observations. Compare with the separate reference."""

from __future__ import annotations

from copy import deepcopy
from math import inf
from typing import Any

from inquiry.agent import Inquiry, replay

from .oracle import Reference, require

Data = dict[str, Any]


def decode(expr: list, task: Data, ref: Reference) -> frozenset[str]:
    cols = task["fields"]
    require(1 <= len(expr) <= 2, "unavailable expression")
    rows = set(ref.domain)
    for left, op, right in expr:
        require(left != right and op in ("=", "<"), "invalid comparator")
        i, j = cols.index(left), cols.index(right)
        rows = {x for x in rows if (x[i] == x[j] if op == "=" else x[i] < x[j])}
    return frozenset(rows)


def check_step(task: Data, ref: Reference, out: Data, seen: dict, paid: int) -> None:
    worlds = ref.fits(ref.all_rules, seen)
    prior = ref.fits(ref.base, seen)
    require(worlds, "inconsistent ground truth")
    require(out["single"] == len(prior) and out["expanded"] == len(worlds), "candidate coverage")
    if not prior:
        witness = {x: seen[x] for x in out["refutation"]}
        require(not ref.fits(ref.base, witness), "unfounded withdrawal")
        for x in witness:
            require(
                ref.fits(ref.base, {a: b for a, b in witness.items() if a != x}), "long witness"
            )
    else:
        require("refutation" not in out, "false withdrawal")
    left = task["budget"] - paid
    require(out["spent"] == paid and out["remaining"] == left and left >= 0, "bad accounting")
    need = ref.minimum(worlds)
    status = (
        "settled"
        if need == 0
        else "blocked"
        if need == inf
        else "over_budget"
        if need > left
        else "ask"
    )
    require(out["status"] == status, f"expected {status}, received {out['status']}")
    require(out["minimum"] == (None if need == inf else need), "different minimum")
    if not need:
        require("question" not in out and set(out["answer"]) == ref.targets, "needless read")
        for world in worlds:
            require(all(v == int(x in world) for x, v in out["answer"].items()), "bad answer")
        return
    require("answer" not in out, "premature commitment")
    require(("question" in out) == (status == "ask"), "unapproved action")
    q = out.get("question") or out["research"]
    a, b = [decode(expr, task, ref) for expr in q["alternatives"]]
    require(a in worlds and b in worlds and q["target"] in (a ^ b) & ref.targets, "not a conflict")
    require(q["predictions"] == [int(q["target"] in w) for w in (a, b)], "bad forecast")
    require(set(q["separating"]) == a ^ b, "wrong separation")
    if need == inf:
        require(not (a ^ b) & ref.allowed, "a denied distinction is available")
        return
    if need > left:
        require(out["short"] == need - left, "budget gap")
    x = q["input"]
    require(
        x not in seen and x in ref.allowed and x in a ^ b and q["cost"] == ref.cost[x],
        "unlicensed, redundant or irrelevant experiment",
    )
    require(set(q["branches"]) == {"0", "1"}, "missing outcome")
    tails = []
    for bit, plan in q["branches"].items():
        subset = ref.fits(worlds, {x: int(bit)})
        tails.append(ref.minimum(subset))
        require(subset and plan["remaining_cost"] == tails[-1], "bad follow-up estimate")
        if not tails[-1]:
            require(
                plan["answer"] == {k: int(k in next(iter(subset))) for k in ref.targets},
                "wrong branch promise",
            )
        else:
            y = plan["next"]
            require(y in ref.allowed and y not in {*seen, x}, "bad next step")
            children = [ref.fits(subset, {y: v}) for v in (0, 1)]
            require(
                all(children) and ref.cost[y] + max(map(ref.minimum, children)) == tails[-1],
                "not an optimal continuation",
            )
    require(ref.cost[x] + max(tails) == need, "avoidable expense")


def old_control(ref: Reference, task: Data, actual: frozenset[str]) -> Data:
    """Allow the old language its own optimal policy and exactly the same prices."""
    current = ref.fits(ref.base, task["seen"])
    if not current or ref.minimum(current) > task["budget"]:
        return {"result": "stopped", "spent": 0}
    paid = 0
    while not ref.common(current):
        for x in sorted(ref.allowed, key=lambda key: (ref.cost[key], key)):
            yes = frozenset(w for w in current if x in w)
            if not yes or yes == current:
                continue
            no = current - yes
            if ref.cost[x] + max(ref.minimum(yes), ref.minimum(no)) == ref.minimum(current):
                current = yes if x in actual else no
                paid += ref.cost[x]
                break
        else:
            raise AssertionError("no witness for reference cost")
    require(paid <= task["budget"], "old policy over budget")
    ok = next(iter(current)) & ref.targets == actual & ref.targets
    return {"result": "correct" if ok else "wrong", "spent": paid}


def probe_trial(kind: str, task: Data, hidden: list[Data]) -> Data:
    ref = Reference(task)
    actual = [frozenset(x for x, v in table.items() if v) for table in hidden]
    require(all(w in ref.worlds for w in actual), "generator and reference disagree")
    session = Inquiry(task)
    root = session.decide()
    tree: dict[tuple[int, ...], Data] = {}

    def visit(s: Inquiry, seen: dict, paid: int, path: tuple[int, ...]) -> None:
        out = s.decide()
        check_step(task, ref, out, seen, paid)
        tree[path] = out
        if out["status"] != "ask":
            return
        q = out["question"]
        for bit in (0, 1):
            child = deepcopy(s)
            child.receive({"ticket": q["ticket"], "value": bit})
            visit(child, {**seen, q["input"]: bit}, paid + ref.cost[q["input"]], path + (bit,))
            actual_step = tree[path + (bit,)]
            promised = q["branches"][str(bit)]
            require(actual_step["status"] in ("settled", "ask"), "dead end")
            require(actual_step["minimum"] == promised["remaining_cost"], "changed cost")
            if "next" in promised:
                require(actual_step["question"]["input"] == promised["next"], "changed plan")
            else:
                require(actual_step["answer"] == promised["answer"], "changed prediction")

    visit(session, task["seen"], 0, ())
    plans = []
    outcomes = []
    for world in actual:
        path: tuple[int, ...] = ()
        reads = []
        receipts = []
        while tree[path]["status"] == "ask":
            q = tree[path]["question"]
            bit = int(q["input"] in world)
            reads.append([q["input"], bit, q["cost"]])
            receipts.append({"ticket": q["ticket"], "value": bit})
            path += (bit,)
        final = replay(task, receipts)
        history = final.pop("history")
        require(len(history) == len(reads) and final == tree[path], "replay changed decision")
        require(final["spent"] == sum(v[2] for v in reads), "actual charge")
        if final["status"] == "settled":
            require(
                final["answer"] == {x: int(x in world) for x in ref.targets},
                "wrong delivery on held-out source",
            )
            outcomes.append("correct")
        else:
            require(
                not reads and final["status"] in ("over_budget", "blocked"), "avoidable abstention"
            )
            outcomes.append("stopped")
        plans.append(reads)
    prior = ref.fits(ref.base, task["seen"])
    controls = [old_control(ref, task, w) for w in actual]
    if kind == "paired":
        require(
            len(actual) == 2 and prior == {actual[0]} and actual[0] != actual[1],
            "pair lacks a convincing old rule",
        )
        require(
            all(len(p) == 1 for p in plans) and plans[0][0][1] != plans[1][0][1],
            "one reading must separate twins",
        )
        require([r["result"] for r in controls] == ["correct", "wrong"], "bad baseline")
    greedy = ref.greedy(ref.worlds)
    report = {
        "task": kind,
        "public": task,
        "status": root["status"],
        "single": len(prior),
        "expanded": len(ref.worlds),
        "minimum": root["minimum"],
        "greedy": None if greedy == inf else greedy,
        "tree_nodes": len(tree),
        "traces": plans,
        "old": controls,
        "outcomes": outcomes,
    }
    ref.minimum.cache_clear()
    return report


def screen_trial(task: Data, i: int, j: int, table: str) -> Data:
    def observe(x: str) -> int:
        return int(table[2 * int(x[i]) + int(x[j])])

    session = Inquiry(task)
    asked: set[str] = set()
    counts: dict[str, int] = {}
    while True:
        out = session.decide()
        if out["status"] != "ask":
            break
        q = out["question"]
        x = q["input"]
        require(x not in asked and len(x) == task["size"] and not set(x) - {"0", "1"}, "bad input")
        require(q["cost"] == 1 and out["spent"] == len(asked) < 44, "switch budget")
        if q["stage"] == "bisect":
            a, b = q["pair"]
            require(a in asked and b in asked and observe(a) != observe(b), "spurious contrast")
            distance = sum(p != t for p, t in zip(a, b))
            require(
                max(sum(p != t for p, t in zip(x, r)) for r in (a, b)) <= (distance + 1) // 2,
                "did not halve the contrast",
            )
        counts[q["stage"]] = counts.get(q["stage"], 0) + 1
        asked.add(x)
        session.receive({"ticket": q["ticket"], "value": observe(x)})

    require(out["status"] == "settled" and out["spent"] == len(asked) <= 44, "missing conclusion")
    expected = []
    if table[0:2] != table[2:4]:
        expected.append(i + 1)
    if table[::2] != table[1::2]:
        expected.append(j + 1)
    ans = out["answer"]
    require(ans["columns"] == sorted(expected), "incorrect relevant columns")
    for pos, y in enumerate(table):
        values = {i + 1: str(pos // 2), j + 1: str(pos % 2)}
        key = "".join(values[c] for c in ans["columns"])
        require(ans["table"][key] == int(y), "incorrect law")
    # Holding all other fields off, only these two single-switch measurements
    # can possibly change the baseline. Report what such a scan overlooks.
    isolated = int(table[0] != table[2]) + int(table[0] != table[1])
    return {
        "task": "screen",
        "indices": [i + 1, j + 1],
        "truth": table,
        "reads": len(asked),
        "stages": counts,
        "answer": ans,
        "isolated_missed": len(expected) - isolated,
    }
