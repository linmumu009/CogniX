"""An acquired relationship faces a silent context change in the same continuing agent."""

from __future__ import annotations

from random import Random

from adaptive_study import schedule
from discovery.agent import Agent
from discovery.record import Data, digest
from ..concepts.oracle import require
from ..discovery.oracle import checked
from ..discovery.performance import Tape, outside
from ..discovery.suspicion import scaled
from ..discovery.worlds import Law, project, task


def manifests(seed: int, c: Data, f: Law, j: int) -> Data:
    """Stress case. Balanced strata make even rare relations observable in a finite queue."""
    rng = Random(f"link.{seed}.{c['family']}")
    key = c["waves"][0]["work"]["present"]["criterion"]
    pool: dict[tuple[int, int], list[str]] = {(i, v): [] for i in range(2) for v in range(2)}
    for i in range(1 << 11):
        x = format(i, "011b")
        pool[int(x[j]), f(x)].append(x)
    require(all(pool.values()), "empty stratum")
    now = task(rng, key, n=11, count=12, k=1, unit=True)
    for i, r in enumerate(now["items"]):
        r["x"] = rng.choice(pool[int(i >= 6), int(i % 2 == 0)])
    jobs = []
    for i in range(24):
        k = 1 if i % 2 else 16
        t = task(rng, key, n=11, count=16, k=k, unit=True)
        rare = rng.sample(range(16), 2)
        for a, r in enumerate(t["items"]):
            r["x"] = rng.choice(pool[1, int((a in rare) == (k == 1))])
        jobs.append(t)
    return {"present": now, "queue": jobs, "audit": [r["id"] for r in now["items"]], "budget": 3}


def summarize(r: Data) -> Data:
    d = (r["audit_history"] + [r["audit"]])[0]
    return {
        "cost": r["total"],
        "probes": r["audit_spent"],
        "first": d.get("item"),
        "value": d.get("net_value"),
        "found": r["audit"]["status"] == "withdrawn",
        "retired": r["retired"],
        "tip": r["tip"],
    }


def run(seed: int, c: Data, f: Law, records: list[Data], score: Data, index: int) -> Data:
    source = Agent()
    tape = Tape(saved=records)
    for t, r in zip(c["waves"], score["runs"], strict=True):
        actual = checked(source, t, f, tape)
        require(actual["tip"] == r["tip"], "different prior experience")
    tape.report()
    context = 1 + index % 2
    task = manifests(seed, c, f, context)

    def change(x: str) -> int:
        return f(x) ^ int(x[context])

    proof = None
    records_by_arm: Data = {}
    retrain = None
    for p, price in (("low", 1), ("high", 48)):
        results: Data = {}
        for name, law in (("stable", f), ("changed", change)):
            for action, budget in (("active", 3), ("passive", 0)):
                a = Agent.load(source.export())
                work = {**scaled(task, price), "budget": budget}
                g = {"widths": [], "budget": 0, "price": 8, "calls": 0}
                out = checked(a, {"work": work, "study": g}, law)
                proof = proof or out["delivery"]
                require(
                    proof == out["delivery"]
                    and not proof["conflicts"]
                    and len(proof["readings"]) == 1,
                    "current evidence leaked the change",
                )
                require(
                    out["retired"] == (name == "changed") and not out["study_calls"],
                    "unjustified reuse",
                )
                results[name + "_" + action] = summarize(out)
                if (p, name, action) == ("high", "changed", "active"):
                    # No model or cached proposal may participate in revision.
                    criterion = work["present"]["criterion"]
                    future = project(
                        Random(f"relearn.{seed}.{index}"), criterion, funded=True, calls=0, count=24
                    )
                    plan = schedule(a, future, economize=False)
                    chosen = plan.pop("brief")
                    require(
                        chosen["work"] == future["work"]
                        and set(chosen["study"]["widths"]) <= set(future["study"]["widths"])
                        and all(
                            chosen["study"][k] == future["study"][k]
                            for k in ("budget", "calls", "price")
                        ),
                        "changed authority or questions",
                    )
                    retrain = {"plan": plan}
                    for mode, brief in (("original", future), ("planned", chosen)):
                        review = checked(Agent.load(a.export()), brief, change)
                        require(
                            review["study_reason"] == "funded" and not review["study_calls"],
                            "no fresh study",
                        )
                        v = outside(review["tested"], change)
                        retrain[mode] = {
                            "widths": brief["study"]["widths"],
                            "tested": review["tested"],
                            "origin": review["origin"],
                            "study": review["study_cost"],
                            "total": review["total"],
                            "heldout": v,
                            "exact": bool(v and not v["errors"] and not review["retired"]),
                            "tip": review["tip"],
                        }
                    for stakes, factor in (("short", 1), ("large", 12)):
                        next_work = {**future, "work": scaled(future["work"], factor)}
                        choice = schedule(a, next_work)
                        selected = choice.pop("brief")
                        neutral = {**next_work, "study": g}
                        base = checked(Agent.load(a.export()), neutral, change)
                        acted = checked(Agent.load(a.export()), selected, change)
                        test = outside(acted["tested"], change)
                        require(
                            not acted["study_calls"]
                            and selected["work"] == next_work["work"]
                            and set(selected["study"]["widths"]) <= set(future["study"]["widths"]),
                            "decision exceeded its grant",
                        )
                        retrain[stakes] = {
                            "proposal": choice,
                            "cost": acted["total"],
                            "passive": base["total"],
                            "study": acted["study_cost"],
                            "verified": bool(test and not test["errors"] and not acted["retired"]),
                            "tip": acted["tip"],
                        }
        require(
            all(
                results["changed_active"][k] == results["stable_active"][k]
                for k in ("first", "value")
            ),
            "saw unavailable outcome",
        )
        records_by_arm[p] = results
    return {
        "source": source.version,
        "case": digest(task),
        "context": context,
        "present": proof,
        "relearn": retrain,
        **records_by_arm,
    }
