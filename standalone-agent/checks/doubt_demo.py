"""Replay one entire acquired concept under varying future prices, with the present frozen."""

from __future__ import annotations

import argparse
from fractions import Fraction
from pathlib import Path

from decision_agent.model import parse_json
from discovery.agent import Agent
from discovery.operate import operate
from discovery.record import Data, digest, encode, load
from .concepts.oracle import require
from .discovery import release, worlds
from .discovery.oracle import checked, verify
from .discovery.performance import Tape, reference
from .discovery.suspicion import scaled
from .transfer_review.sequence import manifests

BASE = Path(__file__).resolve().parent
PAGE = BASE.parent / "DISCOVERY.html"


def restore() -> tuple[Agent, Data, worlds.Law, Data]:
    source = release.validate()
    seed = source["rounds"]["A"]["seed"]
    pos = 3
    c = list(worlds.courses(seed, 0))[pos]
    trials = release.read_rows("A", "trials")
    offset = sum(d["calls"] for d in trials[:pos])
    tape = Tape(saved=release.read_rows("A", "responses")[offset : offset + trials[pos]["calls"]])
    agent = Agent()
    f = worlds.environment(c["family"], c["symbol"], c["invert"])
    for job, history in zip(c["waves"], trials[pos]["runs"], strict=True):
        out = checked(agent, job, f, tape)
        require(out["tip"] == history["tip"], "wrong training record")
    require(
        c["family"] == "triple"
        and c["symbol"] == "1"
        and c["invert"] == 1
        and tape.report()["calls"] == 1,
        "wrong illustration",
    )
    proof = [
        parse_json(s)
        for s in (BASE / "transfer_review/sequences.jsonl").read_text("utf8").splitlines()
    ]
    require(
        digest(proof) == load(BASE / "transfer_review/summary.json")["records"],
        "different demonstration",
    )
    anchor = proof[pos]["link"]
    work = manifests(seed, c, f, 2)
    require(agent.version == anchor["source"] and digest(work) == anchor["case"], "wrong context")
    return agent, work, f, anchor


def price_point(owner: Agent, work: Data, law: worlds.Law, price: int, budget: int) -> Data:
    t = {
        "work": {**scaled(work, price), "budget": budget},
        "study": {"widths": [], "budget": 0, "price": 8, "calls": 0},
    }
    s = owner.begin(t)
    out = operate(s, lambda kind, scope, key, x: law(x))
    first = work["present"]
    verify(first, out["delivery"], law)
    for job, result in zip(t["work"]["queue"], out["queue"], strict=True):
        verify(job, result, law)
    require(
        out["status"] == "settled" and not out["study_cost"] and not out["study_calls"],
        "invalid test",
    )
    require(owner.begin(t, out["receipts"]).result() == out, "unequal replay")
    return out


def material() -> Data:
    agent, work, stable, anchor = restore()
    lookup = {r["id"]: r["x"] for r in work["present"]["items"]}
    x = lookup[anchor["present"]["evidence"][0]]
    require(x[2] == "0" and stable(x) == 1, "not a silent change")

    def changed(w: str) -> int:
        return stable(w) ^ int(w[2])

    def outside(w: str) -> int:
        return stable(w) ^ int((w[3] != w[4]) != (x[3] != x[4]))

    lots = []
    for price in range(1, 49):
        options = {}
        decision = None
        for key, f in (("stable", stable), ("changed", changed), ("outside", outside)):
            active = price_point(agent, work, f, price, 3)
            base = price_point(agent, work, f, price, 0)
            ask = (active["audit_history"] + [active["audit"]])[0]
            require(base["delivery"] == active["delivery"] == anchor["present"], "answer changed")
            require(not base["probes"] and not active["delivery"]["conflicts"], "unfair baseline")
            if decision is None:
                decision = ask
            require(ask == decision, "knowledge of future")
            if price in (1, 48) and key != "outside":
                ref = anchor["low" if price == 1 else "high"]
                require(
                    active["tip"] == ref[key + "_active"]["tip"]
                    and base["tip"] == ref[key + "_passive"]["tip"],
                    "different endpoint",
                )
            predict = reference(active["tested"])
            observations = [[lookup[i], predict(lookup[i]), y] for i, y in active["probes"]]
            options[key] = {
                "checks": observations,
                "early": active["audit"]["status"] == "withdrawn",
                "retired": active["retired"],
                "cost": active["total"],
                "passive": base["total"],
            }
        assert decision
        lots.append(
            {
                "price": price,
                "ask": lookup.get(decision.get("item")),
                "gain": round(float(Fraction(*decision["net_value"])), 4),
                "exact": decision["net_value"],
                "survivors": decision["survivors"],
                "outcome": options,
            }
        )
    prices = [p["price"] for p in lots if p["ask"]]
    require(
        prices == list(range(min(prices), 49)) and min(prices) > 1, "different decision threshold"
    )
    return {
        "source": agent.version,
        "before": x,
        "hazard": active["risk"]["hazard"],
        "first": min(prices),
        "trials": lots,
    }


def render(data: Data) -> str:
    template = (BASE / "doubt_demo.html").read_text("utf8")
    require(template.count("@@TRACE@@") == 1, "incorrect template")
    return template.replace("@@TRACE@@", encode(data).replace("<", "\\u003c"))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--write", action="store_true")
    args = p.parse_args()
    rows = material()
    release.put(PAGE, render(rows), args.write)
    print("Checked", digest(rows), "first", rows["first"])
