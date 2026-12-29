"""Verify the actual charged prefix, certification and fresh evidence independently."""

from __future__ import annotations

from discovery.agent import Agent
from discovery.operate import operate, Proposer
from discovery.record import Data
from ..concepts.oracle import require
from .worlds import Law


def due(t: Data, ys: list[int]) -> bool | None:
    k = t["goal"]["at_least"]
    if sum(ys) >= k:
        return True
    if len(t["items"]) - ys.count(0) < k:
        return False
    return None


def verify(t: Data, out: Data, f: Law) -> None:
    keys = {r["id"]: r for r in t["items"]}
    seen: dict[str, int] = {}
    spent = 0
    for i, v in out["readings"]:
        require(
            i not in seen and i not in t.get("blocked", []) and due(t, list(seen.values())) is None,
            "late or forbidden read",
        )
        require(v == f(keys[i]["x"]), "incorrect raw evidence")
        seen[i] = v
        spent += keys[i]["cost"]
    target = due(t, [f(r["x"]) for r in t["items"]])
    require(
        type(out["answer"]) is bool
        and out["answer"] == target
        and spent == out["spent"] <= t["budget"],
        "wrong verdict or bill",
    )
    assert target is not None
    proof = out["evidence"]
    need = t["goal"]["at_least"] if target else len(keys) - t["goal"]["at_least"] + 1
    require(
        len(set(proof)) == len(proof) == need and all(seen[i] == int(target) for i in proof),
        "unpaid verdict",
    )


def checked(agent: Agent, task: Data, f: Law, proposer: Proposer | None = None) -> Data:
    observed: list[tuple[str, str, str, str, int]] = []

    def measure(kind: str, scope: str, key: str, x: str) -> int:
        y = f(x)
        observed.append((kind, scope, key, x, y))
        return y

    session = agent.begin(task)
    out = operate(session, measure, proposer)
    require(out["status"] == "settled", "failed work")
    w = task["work"]
    curr = w["present"]
    expected = []
    fee = calls = 0
    studies: set[str] = set()
    widths: set[int] = set()
    for q, r in zip(out["history"], out["receipts"], strict=True):
        require(r["ticket"] == q["ticket"], "unmatched receipt")
        if q["status"] == "observe":
            xs = q["inputs"]
            require(
                len(xs) == len(set(xs)) == q["cost"] and not studies.intersection(xs),
                "repeated lab item",
            )
            require(all(len(x) in task["study"]["widths"] for x in xs), "unlicensed controls")
            if q["purpose"] == "validate":
                n = len(xs[0])
                require(
                    len(widths) >= 2 and all(len(x) not in widths for x in xs),
                    "missing independent validation",
                )
                core = [x for x in xs if len(x) == n]
                require(
                    len(core) == 2**n
                    if n <= 7
                    else {x.count("1") for x in core} == set(range(n + 1)),
                    "partial test",
                )
                require(set(q["forecast"]) == {0, 1}, "no discriminating prediction")
            widths.update(map(len, xs))
            for x, y in zip(xs, r["values"], strict=True):
                expected.append((q["purpose"], curr["scope"], "", x, y))
            fee += len(xs)
            studies.update(xs)
        elif q["status"] == "propose":
            calls += 1
            require(
                all(x in studies and f(x) == y for x, y in q["rows"]),
                "proposal received unpaid inputs",
            )
            fee += task["study"]["price"]
    if out["study_reason"] == "funded" and out["tested"]:
        tests = [
            (q, r)
            for q, r in zip(out["history"], out["receipts"])
            if q.get("purpose") == "validate"
        ]
        require(
            tests
            and tests[-1][0]["forecast"] == tests[-1][1]["values"]
            and tests[-1][0]["candidate"] == out["tested"],
            "uncertified promotion",
        )
    require(
        fee == out["study_cost"] <= task["study"]["budget"]
        and calls == out["study_calls"] <= task["study"]["calls"],
        "study fee",
    )
    total = fee
    for ix, (t, r) in enumerate(
        zip([curr, *w["queue"]], [out["delivery"], *out["queue"]], strict=True)
    ):
        verify(t, r, f)
        total += r["spent"]
        items = {v["id"]: v for v in t["items"]}
        for k, y in r["readings"]:
            expected.append(("dispatch" if ix else "deliver", t["scope"], k, items[k]["x"], y))
        if not ix:
            paid = {k for k, y in r["readings"]}
            price = 0
            for (i, y), record in zip(out["probes"], out["audit_history"], strict=True):
                require(
                    i not in paid and i in w["audit"] and record["net_value"][0] > 0,
                    "unjustified doubt",
                )
                paid.add(i)
                price += items[i]["cost"]
                expected.append(("audit", curr["scope"], i, items[i]["x"], y))
            require(price == out["audit_spent"] <= w["budget"], "unaccounted challenges")
            total += price
    require(
        total == out["total"] and observed == expected, "changed evidence or unbilled observation"
    )
    replay = agent.begin(task, out["receipts"])
    require(replay.result() == out, "restart diverged")
    agent.commit(session)
    return out


def compact(out: Data) -> Data:
    return {
        k: out[k]
        for k in (
            "tip",
            "study_cost",
            "study_calls",
            "delivery_spent",
            "audit_spent",
            "total",
            "tested",
            "retired",
            "origin",
            "old_collision",
            "study_stop",
            "study_reason",
            "risk",
            "support",
        )
    }
