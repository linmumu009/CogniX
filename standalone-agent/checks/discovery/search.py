"""A stronger ablation with a separate local search procedure and its own measured cost."""

from __future__ import annotations

from discovery.agent import Agent
from discovery.record import Data
from discovery.search import Search, expressions, Router
from ..concepts.oracle import require
from .oracle import checked
from .performance import outside, Tape
from .worlds import PRICE, RELATIONS, courses, environment


def run(seed: int, side: int, rows: list[Data], records: list[Data]) -> Data:
    results = []
    offset = 0
    for c, actual in zip(courses(seed, side), rows, strict=True):
        f = environment(c["family"], c["symbol"], c["invert"])
        a = Agent()
        supplier = Search()
        out = [checked(a, job, f, supplier) for job in c["waves"]]
        cost = sum(r["total"] for r in out) - len(supplier.offered) * PRICE
        test = outside(out[0]["tested"], f)
        # A counterfactual router commits at the FIRST request. It cannot
        # use holdout correctness or knowledge of a subsequent failure.
        choose = bool(supplier.offered and not supplier.offered[0])
        exact = bool(test and not test["errors"] and not any(t["retired"] for t in out))
        # Replay the complete routed agent with the same questions and recorded proposals.
        remote = Tape(saved=records[offset : offset + actual["calls"]])
        offset += actual["calls"]
        router = Router(remote)
        routed = Agent()
        flow = [checked(routed, job, f, router) for job in c["waves"]]
        require(
            [t["tip"] for t in flow] == [t["tip"] for t in (actual["runs"] if choose else out)],
            "post-hoc or divergent routing",
        )
        require(
            router.model_calls == remote.count == (actual["calls"] if choose else 0),
            "unpriced model use",
        )
        require(
            sum(r["total"] for r in flow) - router.local_calls * PRICE
            == (actual["cost"] if choose else cost),
            "inconsistent routing costs",
        )
        results.append(
            {
                "family": c["family"],
                "proposal_slots": len(supplier.offered),
                "checked": supplier.tried,
                "offered": supplier.offered,
                "transfer": test,
                "exact": exact,
                "cost": cost,
                "routed_to_model": choose,
                "route_cost": actual["cost"] if choose else cost,
                "route_exact": actual["exact"] if choose else exact,
                "route_calls": actual["calls"] if choose else 0,
            }
        )
    require(offset == len(records), "extra calls")
    return {
        "rows": results,
        "pool": len(expressions()),
        "new_exact": sum(t["exact"] for t in results if t["family"] in RELATIONS),
        "route_new_exact": sum(t["route_exact"] for t in results if t["family"] in RELATIONS),
        **{k: sum(t[k] for t in results) for k in ("cost", "route_cost", "route_calls", "checked")},
    }
