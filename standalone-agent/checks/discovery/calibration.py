"""Does experience alone change the price at which an agent starts looking?"""

from __future__ import annotations

from fractions import Fraction

from discovery.agent import Agent
from discovery.operate import operate
from discovery.record import Data, digest
from ..concepts.oracle import require
from .performance import compile_ref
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


def alternatives(words: tuple[str, ...], rule: Data) -> list[dict[str, int]]:
    """Reconstruct the actual cells independently of the planner, even after compression."""
    functions = [compile_ref(t)[1] for t in rule["features"]]
    cells = {w: int("".join(str(int(f(w, w[::-1], 0))) for f in functions), 2) for w in words}
    base = {w: rule["table"][i] for w, i in cells.items()}
    require(all(stable(w) == y for w, y in base.items()), "different rule predictions")
    options = [base, {w: 1 - y for w, y in base.items()}]
    for cell in range(len(rule["table"])):
        options.append({w: y ^ int(cells[w] == cell) for w, y in base.items()})
    for j in (0, -1, 1, -2, 2, -3):
        for bit in "01":
            options.append({w: y ^ int(w[j] == bit) for w, y in base.items()})
    return [v for i, v in enumerate(options) if v not in options[:i]]


def review(work: Data, out: Data, prior: list[Fraction]) -> list[Fraction]:
    """Rebuild the likelihood with string-valued worlds and no mask or planner."""
    jobs = [work["present"], *work["queue"]]
    worlds = alternatives(tuple(r["x"] for t in jobs for r in t["items"]), out["tested"])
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


def matched(seed: int, count: int, agent: Agent, own: int, stats: tuple[Data, Data]) -> Data:
    pairs = []
    for case, j in cases(seed + 205, count):
        work = scaled(case, 5)
        brief = automatic(work, fund=False)
        responses = []
        for index, stat in enumerate(stats):
            # One automatic decision and one counterfactual per real history.
            # Clamp only the other history's learned risk, preserving the actual rule.
            spec = (
                brief
                if index == own
                else {**brief, "work": {**brief["work"], "hazard": stat["next"]}}
            )
            s = agent.begin(spec)
            out = operate(s, lambda kind, scope, key, x: stable(x))
            require(
                out["status"] == "settled" and out["risk"]["hazard"] == stat["next"],
                "ignored own history",
            )
            require((out["risk"]["source"] == "experience") == (index == own), "wrong intervention")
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
        "representation": low["tested"],
        "pairs": len(pairs),
        "calm_asks": sum(p[0] for p in pairs),
        "volatile_asks": sum(p[1] for p in pairs),
        "changed": pairs.count([False, True]),
        "opposite": pairs.count([True, False]),
        "digest": digest(pairs),
    }


def run(seed: int, count: int = TRIALS) -> Data:
    calm, info = train(seed, False)
    volatile, other = train(seed, True)
    require(info["next"][0] < info["initial"][0] < other["next"][0], "history not learned")
    left = matched(seed, count, calm, 0, (info, other))
    right = matched(seed, count, volatile, 1, (info, other))
    return {
        "calm": info,
        "volatile": other,
        "pairs": count,
        "by_rule": [left, right],
        "calm_asks": left["calm_asks"],
        "volatile_asks": right["volatile_asks"],
        "changed": min(left["changed"], right["changed"]),
        "opposite": max(left["opposite"], right["opposite"]),
        "digest": digest([left, right]),
    }
