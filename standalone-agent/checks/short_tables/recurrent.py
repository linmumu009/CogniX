"""On first exposure all enumerated change scenarios fail. Test what a second exposure buys."""

from __future__ import annotations

from collections import defaultdict
from copy import deepcopy
from random import Random

from discovery.agent import Agent as Original
from discovery.record import Data, digest
from reflection import Agent
from ..concepts.oracle import require
from ..discovery.oracle import checked
from ..discovery.performance import Tape, reference
from ..discovery.suspicion import scaled
from ..discovery.worlds import Law, project, task
from ..relations import cases
from ..relations.__main__ import read, validate


def acquired(tag: str, family: str) -> tuple[Original, Law, str]:
    """Rebuild the exact model-earned history before the new intervention."""
    m = validate()["trials"][tag]
    c = next(t for t in cases.courses(m["seed"], m["side"]) if t["family"] == family)
    row = next(r for r in read(tag, "trials") if r["family"] == family)
    require(row["extra"] and row["material"] == digest(c), "not an earned representation")
    owner = Original()
    f = cases.truth(family, m["side"])
    tape = Tape(saved=row["agent"]["hints"])
    for brief in c["waves"]:
        checked(owner, brief, f, tape)
    require(
        owner.version == row["link"]["source"] and tape.report()["calls"] == 1,
        "different acquisition",
    )
    return owner, f, c["waves"][0]["work"]["present"]["criterion"]


def miss(x: str, operation: str) -> int:
    a, b = int(x[3]), int(x[-4])
    return {"xor": a ^ b, "and": a & b, "or": a | b}[operation]


def pressure(rng: Random, key: str, f: Law, g: Law) -> Data:
    """Fix both three-bit edges and the predicted outcome of every current item."""
    groups: dict[str, dict[tuple[int, int], list[str]]] = defaultdict(lambda: defaultdict(list))
    pool: dict[int, list[str]] = defaultdict(list)
    for i in range(1 << 12):
        x = format(i, "012b")
        y, p, q = f(x), g(x), int(x[4])
        if y:
            groups[x[:3] + x[-3:]][p, q].append(x)
        if p and q:
            pool[y].append(x)
    bins = max(groups.values(), key=lambda b: min(len(b[i, j]) for i in range(2) for j in range(2)))
    require(
        all(len(v) >= 2 for v in bins.values()) and pool[0] and pool[1], "insufficient ambiguity"
    )
    now = task(rng, key, n=12, count=8, k=1, unit=True)
    for i, item in enumerate(now["items"]):
        item["x"] = bins[i % 2, (i // 2) % 2][i // 4]
    queue = []
    for turn in range(24):
        k = 16 if turn % 2 else 1
        t = task(rng, key, n=12, k=k, unit=True)
        rare = rng.sample(range(16), 2)
        for i, item in enumerate(t["items"]):
            item["x"] = rng.choice(pool[int((i in rare) == (k == 1))])
        queue.append(t)
    return {"present": now, "queue": queue, "audit": [r["id"] for r in now["items"]], "budget": 3}


def expose(original: Original, seed: int, key: str, f: Law, g: Law) -> tuple[Original, Agent, Data]:
    """Same paid history and hazard in both arms, including withdrawal and independent retraining."""
    rng = Random(f"exposure.{seed}")
    baseline = deepcopy(original)
    memory = Agent.resume_original(baseline.export())
    prior = project(rng, key, funded=False, count=48)
    for b in prior["work"]["queue"]:
        b["goal"]["at_least"] = 8
    again = project(rng, key, funded=True, calls=0, count=12)
    out = []
    for brief, law in [(prior, lambda x: f(x) ^ g(x)), (again, f)]:
        a = checked(baseline, brief, law)
        b = checked(memory, brief, law)
        require(a == b and baseline.version == memory.version, "different past before intervention")
        out.append(b)
    past, restored = out
    require(
        past["retired"]
        and not past["support"]["remaining"]
        and restored["tested"]
        and not restored["retired"]
        and not restored["study_calls"],
        "invalid exposure",
    )
    saved = memory.export()
    reloaded = Agent.load(saved)
    require(reloaded.concerns() == memory.concerns(), "lost concern")
    return (
        baseline,
        reloaded,
        {
            "exposure": past["total"],
            "retrain": restored["total"],
            "risk": restored["risk"]["next"],
            "prior": memory.version,
            "before": past["tested"],
            "after": restored["tested"],
            "learned": memory.concerns(),
        },
    )


def run(source: Original, seed: int, f: Law, key: str, op: str) -> Data:
    def g(x: str) -> int:
        return miss(x, op)

    original, learned, history = expose(source, seed, key, f, g)
    manifest = pressure(Random(f"pressure.{seed}"), key, f, g)
    proof = None
    report: Data = {}
    for arm, agent in (("fixed", original), ("learned", learned)):
        for cost, price in (("low", 1), ("high", 48)):
            work = scaled(manifest, price)
            study = {"budget": 0, "price": 8, "calls": 0, "widths": []}
            brief = {"work": work, "study": study}
            action = None
            results: Data = {}
            for world, law in (
                ("stable", f),
                ("repeat", lambda x: f(x) ^ g(x)),
                ("other", lambda x: f(x) ^ int(x[4])),
            ):
                branch = deepcopy(agent)
                out = checked(branch, brief, law)
                proof = proof or out["delivery"]
                first = (out["audit_history"] + [out["audit"]])[0]
                action = action or first
                require(
                    action == first
                    and proof == out["delivery"]
                    and not proof["conflicts"]
                    and len(proof["readings"]) == 1
                    and out["risk"]["hazard"] == history["risk"],
                    "unfair current comparison",
                )
                require(
                    out["retired"] == (world != "stable") and not out["study_calls"],
                    "unsafe delivery",
                )
                if arm == "learned" and cost == "high" and world == "repeat":
                    require(
                        Agent.load(branch.export()).version == branch.version, "divergent restart"
                    )
                results[world] = {
                    "cost": out["total"],
                    "fee": out["audit_spent"],
                    "early": out["audit"]["status"] == "withdrawn",
                    "retired": out["retired"],
                    "tip": out["tip"],
                }
            assert action
            report[arm + "_" + cost] = {
                "first": action.get("item"),
                "gain": action["net_value"],
                "past": action.get("past_exceptions", []),
                "outcomes": results,
            }
    truth = reference(history["after"])
    require(
        all(
            truth(x["x"]) == f(x["x"])
            for t in [manifest["present"], *manifest["queue"]]
            for x in t["items"]
        ),
        "wrong starting rule",
    )
    return {"history": history, "case": digest(manifest), "proof": proof, "operation": op, **report}
