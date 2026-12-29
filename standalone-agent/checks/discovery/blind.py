"""Two indistinguishable histories. Only a new question separates the environments."""

from __future__ import annotations

from itertools import product
from pathlib import Path

from discovery.features import load_expr
from discovery.learning import Laboratory
from discovery.record import Data, load, reply
from ..concepts.oracle import require
from .performance import outside


def mirror(x: str) -> int:
    return int(x == x[::-1])


def fixed(x: str) -> int:
    return int(x[:3] == x[::-1][:3])


def run() -> Data:
    # Pilot proposal 3 was a conjunction over two fixed pairs, not a quantified variable.
    pilot = load(Path(__file__).with_name("pilot.json"))
    expr = reply(pilot["result"])["proposals"][2]
    library = (load_expr(expr),)
    past = [[x, mirror(x)] for n in range(4, 7) for x in map("".join, product("01", repeat=n))]
    data = {
        "scope": "same-history",
        "criterion": "reading",
        "observations": past,
        "widths": [7, 8, 9, 10],
        "price": 8,
        "calls": 0,
        "budget": 200,
        "opportunity": 400,
    }
    no = Laboratory({**data, "widths": [7]}, library=library).decide()
    require(no.get("reason") == "unlicensed_distinction", "ignored unresolved alternative")
    results: Data = {}
    first = None
    for f in (mirror, fixed):
        s = Laboratory(data, library=library)
        q = s.decide()
        if first is None:
            first = q
        require(q == first and q["purpose"] == "validate", "lookahead")
        challenge = q["challenge"]
        words = q["inputs"]
        core = [w for w in words if len(w) == 7]
        require(
            len(core) == 128 and all(f(x) == mirror(x) for x in [*core, *(p[0] for p in past)]),
            "histories differ",
        )
        distinct = challenge["input"]
        require(
            len(distinct) == 8 and distinct in words and fixed(distinct) != mirror(distinct),
            "missed distinction",
        )
        while q["status"] == "observe":
            s.receive({"ticket": q["ticket"], "values": [f(x) for x in q["inputs"]]})
            q = s.decide()
        out = s.result()
        verdict = outside(out.get("rule"), f)
        require(
            q["status"] == "tested" and verdict and not verdict["errors"] and not out["calls"],
            "wrong revision",
        )
        require(
            Laboratory(data, library=library, receipts=out["receipts"]).result() == out,
            "unstable fork",
        )
        results[f.__name__] = {
            "rule": out["rule"],
            "origin": out["origin"],
            "spent": out["spent"],
            "failures": [len(e["mistakes"]) for e in out["history"]],
            "transfer": verdict,
        }
    require(
        results["mirror"]["failures"] == [0] and results["fixed"]["failures"] == [1, 0],
        "missing independent recheck",
    )
    return {
        "component": expr,
        "history": len(past),
        "agree_on_next": len(core),
        "challenge": challenge,
        "without_permission": no["reason"],
        **results,
    }
