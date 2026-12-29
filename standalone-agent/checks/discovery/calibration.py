"""Does experience alone change the price at which an agent starts looking?"""

from __future__ import annotations

from fractions import Fraction

from discovery.agent import Agent
from discovery.operate import operate
from discovery.record import Data, digest
from ..concepts.oracle import require
from .bellman import possibilities
from .oracle import checked, verify
from .suspicion import TRIALS, cases, scaled, stable


def automatic(work: Data, *, fund: bool) -> Data:
    o = work.copy()
    o.pop("hazard")
    return {
        "work": o,
        "study": {
            "widths": [2, 3, 4, 5, 6] if fund else [],
            "budget": 100 if fund else 0,
            "calls": 0,
            "price": 8,
        },
    }


def review(work: Data, out: Data, prior: list[Fraction]) -> list[Fraction]:
    """Rebuild the likelihood with string-valued worlds and no mask or planner."""
    jobs = [work["present"], *work["queue"]]
    worlds = possibilities(tuple(r["x"] for t in jobs for r in t["items"]))
    matches = []
    for world in worlds:
        good = True
        for i, (t, d) in enumerate(zip(jobs, [out["delivery"], *out["queue"]], strict=True)):
            lookup = {row["id"]: world[row["x"]] for row in t["items"]}
            for k, v in d["readings"] + ([] if i else out["probes"]):
                good &= lookup[k] == v
        matches.append(good)
    support = {
        "original": matches[0],
        "alternatives": len(matches) - 1,
        "remaining": sum(matches[1:]),
    }
    require(out["support"] == support, "inferred unpaid history")
    rates = [Fraction(i, 100) for i in [1, 5, 10, 20, 40, 80]]
    likelihood = [
        (1 - h) * int(matches[0]) + h * Fraction(sum(matches[1:]), len(matches) - 1) for h in rates
    ]
    updated = [p * q for p, q in zip(prior, likelihood)] if any(matches) else prior

    def check_mass(dist: list[Fraction], value: list[int]) -> None:
        expected = sum((p * q for p, q in zip(rates, dist)), Fraction(0)) / sum(dist, Fraction(0))
        require(
            abs(expected - Fraction(value[0], value[1])) <= Fraction(1, 20000), "wrong risk update"
        )

    check_mass(prior, out["risk"]["hazard"])
    check_mass(updated, out["risk"]["next"])
    return updated


def train(seed: int, volatile: bool) -> tuple[Agent, Data]:
    a = Agent()
    rates = [Fraction(1, 6)] * 6
    history = []
    spent = 0
    # The study bench stays the same. On alternating deployments the use context
    # changes after the study, with no public marker; each pair ends in agreement.
    for i, (t, j) in enumerate(cases(seed + 101, 12)):
        work = {**t, "queue": t["queue"][:4]}
        swap = volatile and i % 2 == 0

        def observe(x: str) -> int:
            return stable(x) ^ int(swap and x[j] == "1" and len(x) > 6)

        out = checked(a, automatic(work, fund=True), observe)
        require(bool(out["retired"]) == swap and not out["study_calls"], "missed short reversal")
        rates = review(work, out, rates)
        spent += out["total"]
        history.append(out["risk"])
    replay = Agent.load(a.export())
    require(replay.version == a.version, "forgot experience")
    return replay, {
        "history": history,
        "initial": history[0]["hazard"],
        "next": history[-1]["next"],
        "cost": spent,
        "tip": a.version,
    }


def run(seed: int, count: int = TRIALS) -> Data:
    calm, info = train(seed, False)
    volatile, other = train(seed, True)
    require(info["next"][0] < info["initial"][0] < other["next"][0], "history not learned")
    pairs = []
    for case, j in cases(seed + 205, count):
        work = scaled(case, 5)
        brief = automatic(work, fund=False)
        responses = []
        for agent, stat in ((calm, info), (volatile, other)):
            s = agent.begin(brief)
            out = operate(s, lambda kind, scope, key, x: stable(x))
            require(
                out["status"] == "settled" and out["risk"]["hazard"] == stat["next"],
                "ignored own history",
            )
            for t, d in zip(
                [work["present"], *work["queue"]], [out["delivery"], *out["queue"]], strict=True
            ):
                verify(t, d, stable)
            require(not out["study_cost"] and not out["retired"], "changed experiment")
            responses.append(out)
        low, high = responses
        require(
            low["tested"] == high["tested"] and low["delivery"] == high["delivery"],
            "history also changed rule",
        )
        pairs.append([bool(a["probes"]) for a in responses])
    return {
        "calm": info,
        "volatile": other,
        "pairs": len(pairs),
        "calm_asks": sum(p[0] for p in pairs),
        "volatile_asks": sum(p[1] for p in pairs),
        "changed": pairs.count([False, True]),
        "opposite": pairs.count([True, False]),
        "digest": digest(pairs),
    }
