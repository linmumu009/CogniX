"""Disjoint, unfiltered random short tables. No external calls or lookup of the true code."""

from __future__ import annotations

from random import Random
from typing import Iterator

from discovery.record import Data, digest
from reflection import Agent
from reflection.work import LocalFirst
from relations.proposer import Focus
from ..concepts.oracle import require
from ..discovery.oracle import checked, compact
from ..discovery.performance import old_cost, structural
from ..discovery.worlds import Law, PRICE, WAVES, project
from ..relations import cases
from ..relations.__main__ import read
from ..transfer_review.far import inspect

PER_ROUND = 32
MODES = ("any", "all", "odd", "even")


def law(code: int, mode: str) -> Law:
    table = {format(i, "04b"): (code >> i) & 1 for i in range(16)}

    def f(x: str) -> int:
        flags = [table[x[i : i + 4]] for i in range(len(x) - 3)]
        if mode == "any":
            return int(any(flags))
        if mode == "all":
            return int(all(flags))
        if mode == "odd":
            return sum(flags) % 2
        if mode == "even":
            return int(flags.count(0) % 2 == 0)
        raise ValueError(mode)

    return f


def courses(seed: int) -> Iterator[Data]:
    rng = Random(f"opaque.{seed}")
    codes = rng.sample(range(1, 65535), PER_ROUND)
    for i, code in enumerate(codes):
        name = f"goal-{rng.getrandbits(64):016x}"
        yield {
            "code": code,
            "mode": MODES[i % len(MODES)],
            "waves": [project(rng, name, funded=j == 0) for j in range(WAVES)],
        }


def direct(c: Data, f: Law) -> int:
    return sum(
        old_cost(t, f)[1] for b in c["waves"] for t in (b["work"]["present"], *b["work"]["queue"])
    )


def run(c: Data, f: Law, engine: Focus) -> Data:
    agent = Agent()
    waves = [compact(checked(agent, b, f, engine)) for b in c["waves"]]
    require(Agent.load(agent.export()).version == agent.version, "non-repeatable journal")
    calls = sum(t["study_calls"] for t in waves)
    require(
        calls == len(engine.history) and not any(h["network_slot"] for h in engine.history),
        "external advice",
    )
    prediction = waves[0]["tested"]
    review = inspect(f, prediction, []) if prediction else None
    exact = bool(review and review["exact"] and not any(w["retired"] for w in waves))
    return {
        "waves": waves,
        "cost": sum(w["total"] for w in waves) - PRICE * calls,
        "source": [r["source"] for r in engine.history],
        "evidence": digest(engine.history),
        "review": review,
        "exact": exact,
    }


def revisit(trials: Data) -> Data:
    observations: Data = {}
    for tag, material in trials.items():
        result = []
        for c, previous in zip(
            cases.courses(material["seed"], material["side"]), read(tag, "trials"), strict=True
        ):
            require(digest(c) == previous["material"], "changed assignment")
            f = cases.truth(c["family"], c["side"])
            a = run(c, f, LocalFirst())
            if not previous["agent"]["billed"]:
                require(previous["agent"]["waves"] == a["waves"], "gratuitous change")
            result.append(
                {
                    "family": c["family"],
                    "trace": digest(a),
                    "cost": a["cost"],
                    "exact": a["exact"],
                    "method": a["source"],
                }
            )
        observations[tag] = {
            "exact": sum(r["exact"] for r in result),
            "cost": sum(r["cost"] for r in result),
            "cases": result,
        }
    return observations


def evaluate(c: Data) -> Data:
    f = law(c["code"], c["mode"])
    before = run(c, f, Focus())
    after = run(c, f, LocalFirst())
    return {
        "material": digest(c),
        "code": c["code"],
        "mode": c["mode"],
        "structural": structural(f),
        "without": before,
        "with": after,
        "direct": direct(c, f),
    }


def skewed(seed: int) -> Data:
    # The diagnostic excluded from the earlier balanced intervention. Precisely
    # one length-eleven input has no qualifying window.
    code = sum(1 << i for i in range(16) if i >= 8 or format(i, "04b")[1:].count("1") == 1)
    sample = {**next(courses(seed)), "code": code, "mode": "any"}
    f = law(code, "any")
    exceptions = [x for x in (format(i, "011b") for i in range(2048)) if not f(x)]
    return {"exceptions": exceptions, "trial": evaluate(sample)}


def totals(rows: list[Data]) -> Data:
    return {
        "cases": len(rows),
        "jobs": len(rows) * 144,
        "direct": sum(r["direct"] for r in rows),
        "strong": sum(all(r["structural"].values()) for r in rows),
        **{
            arm: {
                "exact": sum(r[arm]["exact"] for r in rows),
                "published": sum(r[arm]["review"] is not None for r in rows),
                "incorrect": sum(
                    r[arm]["review"] is not None and not r[arm]["review"]["exact"] for r in rows
                ),
                "cost": sum(r[arm]["cost"] for r in rows),
                "more_expensive": sum(r[arm]["cost"] > r["direct"] for r in rows),
            }
            for arm in ("without", "with")
        },
    }
