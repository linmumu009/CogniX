"""Matched trials under unannounced drift. Private labels are used only on request or for scoring."""

from __future__ import annotations

from copy import deepcopy
from itertools import product
from random import Random
from typing import Iterator

from discovery.campaign import Campaign
from discovery.learning import Laboratory
from discovery.record import Data, digest
from ..concepts.oracle import require
from .oracle import verify
from .worlds import Law, task

TRIALS = 24


def stable(x: str) -> int:
    return int(x[0] != x[-1])


def prior() -> Laboratory:
    observations = [[x, stable(x)] for n in (3, 4) for x in map("".join, product("01", repeat=n))]
    spec = {
        "scope": "earlier",
        "criterion": "same",
        "observations": observations,
        "widths": [5],
        "calls": 0,
        "price": 8,
        "opportunity": 100,
        "budget": 32,
    }
    study = Laboratory(spec)
    q = study.decide()
    study.receive({"ticket": q["ticket"], "values": [stable(x) for x in q["inputs"]]})
    require(study.rule is not None, "missing starting belief")
    return study


def cases(seed: int, count: int = TRIALS) -> Iterator[tuple[Data, int]]:
    rng = Random(f"suspicion.{seed}")
    for i in range(count):
        context = 1 + i % 2
        while True:
            present = task(rng, "same", n=8, count=12, k=1, unit=True)
            x = present["items"][0]["x"]
            if stable(x) == 1 and x[context] == "0" and x[3] == x[4]:
                break
        queue = [
            task(rng, "same", n=9, k=rng.choice([1, 16]), context=context, unit=True)
            for _ in range(24)
        ]
        yield {
            "present": present,
            "queue": queue,
            "budget": 3,
            "hazard": [1, 3],
            "audit": [r["id"] for r in present["items"]],
        }, context


def scaled(task: Data, factor: int) -> Data:
    high = deepcopy(task)
    for t in high["queue"]:
        t["budget"] *= factor
        for row in t["items"]:
            row["cost"] *= factor
    return high


def evaluate(
    study: Laboratory, work: Data, law: Law, policy: str = "value", *, replay: bool = False
) -> Data:
    c = Campaign(study, work, policy=policy)
    while (q := c.decide())["status"] in ("deliver", "audit", "dispatch"):
        pay: Data = {"ticket": q["ticket"]}
        if q["status"] == "dispatch":
            prefixes = []
            for w in c.assignments():
                seen = []
                while (i := w.next()) is not None:
                    y = law(w.t.words[i])
                    seen.append(y)
                    w.add(y)
                prefixes.append(seen)
            pay["prefixes"] = prefixes
        else:
            pay["value"] = law(c.present.words[c.present.ids.index(q["item"])])
        c.receive(pay)
    out = c.result()
    require(q["status"] == "settled", "unsettled")
    if replay:
        require(
            Campaign(study, work, policy=policy, receipts=out["receipts"]).result() == out,
            "changed audit",
        )
    first = work["present"]
    delivery = out["delivery"]
    verify(first, delivery, law)
    require(
        len(delivery["readings"]) == 1 and not delivery["conflicts"],
        "visible drift before suspicion",
    )
    paid = {i for i, v in delivery["readings"]}
    bill = 0
    for (i, y), a in zip(out["probes"], out["audit_history"], strict=True):
        row = next(r for r in first["items"] if r["id"] == i)
        require(
            i not in paid and i in work["audit"] and y == law(row["x"]) and a["item"] == i,
            "invalid audit",
        )
        require(policy == "always" or a["net_value"][0] > 0, "free curiosity")
        require(a["old_consistent"], "did not stop on conflict")
        paid.add(i)
        bill += row["cost"]
    require(bill == out["audit_spent"] <= work["budget"], "audit overrun")
    total = bill + delivery["spent"]
    early = out["audit"]["status"] == "withdrawn"
    for t, d in zip(work["queue"], out["queue"], strict=True):
        verify(t, d, law)
        require(not early or not d["use"], "ignored counterexample")
        total += d["spent"]
    require(out["total"] == total, "total")
    decision = (out["audit_history"] + [out["audit"]])[0]
    return {
        "cost": total,
        "paid": bill,
        "early": early,
        "retired": out["retired"],
        "first": decision.get("item"),
        "gain": decision.get("net_value"),
        "proof": delivery["evidence"],
        "action": decision["status"],
        "trace": digest(out),
    }


def paired(case: Data, j: int, study: Laboratory, index: int) -> Data:
    def changed(x: str) -> int:
        return stable(x) ^ int(x[j])

    def outside(x: str) -> int:
        return stable(x) ^ int(x[3] != x[4])

    rows: Data = {}
    for label, price in (("low", 1), ("high", 12)):
        workload = scaled(case, price)
        res: Data = {}
        for key, env in (("stable", stable), ("drift", changed), ("outside", outside)):
            res[key] = {
                p: evaluate(study, workload, env, p, replay=(index == 0))
                for p in ("value", "never", "always", "blank")
            }
            obs = res[key]["value"]
            base = res["stable"]["value"]
            require(
                all(obs[k] == base[k] for k in ("action", "first", "gain", "proof")),
                "used hidden labels",
            )
        rows[label] = res
        for p in ("value", "always", "never"):
            require(not res["stable"][p]["retired"], "false retirement")
            require(not res["drift"][p]["early"] or res["drift"][p]["retired"], "failed to retire")
    high = scaled(case, 12)
    conditions: tuple[tuple[str, Data], ...] = (
        ("empty", {"queue": []}),
        ("unauthorized", {"audit": []}),
        ("exhausted", {"budget": 0}),
        ("small_prior", {"hazard": [1, 1000]}),
        ("large_prior", {"hazard": [2, 3]}),
    )
    for key, kw in conditions:
        result = evaluate(study, {**high, **kw}, stable)
        if key in ("empty", "unauthorized", "exhausted"):
            require(not result["paid"], "pointless or unlicensed challenge")
        rows[key] = result
    return {"case": digest(case), "context": j, **rows}


def run(seed: int, count: int = TRIALS) -> tuple[Data, list[Data]]:
    study = prior()
    rows = [paired(t, j, study, i) for i, (t, j) in enumerate(cases(seed, count))]
    report: Data = {"pairs": count, "increasing": 0, "decreasing": 0}
    for price in ("low", "high"):
        for kind in ("stable", "drift", "outside"):
            group = [r[price][kind] for r in rows]
            report[f"{price}_{kind}"] = {
                p: {
                    "cost": sum(t[p]["cost"] for t in group),
                    "probes": sum(t[p]["paid"] for t in group),
                    **{k: sum(bool(t[p][k]) for t in group) for k in ("first", "early", "retired")},
                }
                for p in ("value", "never", "always", "blank")
            }
    for r in rows:
        low, high = [bool(r[p]["stable"]["value"]["first"]) for p in ("low", "high")]
        report["increasing"] += int(high and not low)
        report["decreasing"] += int(low and not high)
    for key in ("empty", "unauthorized", "exhausted", "small_prior", "large_prior"):
        report[key] = sum(bool(r[key]["first"]) for r in rows)
    return report, rows
