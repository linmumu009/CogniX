"""New environments, separate from both the pilot and the first registration."""

from __future__ import annotations

from random import Random
from typing import Iterator

from discovery.agent import Agent
from discovery.record import Data, digest
from synthesis.projection import Selective
from ..concepts.oracle import require
from ..discovery.oracle import checked, compact
from ..discovery.performance import Tape, old_cost, outside, structural
from ..discovery.worlds import Law, PRICE, WAVES, project
from ..transfer_review.far import inspect

KINDS = (
    "island",
    "zigzag",
    "overlap",
    "echo",
    "edge_run",
    "two_ends",
    "sandwich",
    "bookends",
    "parity",
)


def truth(kind: str, a: str, flip: int) -> Law:
    b = str(1 - int(a))

    def f(x: str) -> int:
        same = x[0] == x[-1]
        if kind == "island":
            result = a + b + b + a in x
        elif kind == "zigzag":
            result = "010" in x or "101" in x
        elif kind == "overlap":
            result = bool(sum(x[i : i + 3] == a * 3 for i in range(len(x) - 2)) % 2)
        elif kind == "echo":
            result = x[:2] == x[-2:]
        elif kind == "edge_run":
            result = x[:2] == a * 2 or x[-2:] == a * 2
        elif kind == "two_ends":
            result = x[0] == x[1] and x[-2] == x[-1]
        elif kind == "sandwich":
            result = same != (a * 3 in x)
        elif kind == "bookends":
            result = same and a * 2 in x
        elif kind == "parity":
            result = same != (a * 2 in x)
        else:
            raise ValueError("unknown test")
        return int(result) ^ flip

    return f


def courses(seed: int, side: int) -> Iterator[Data]:
    rng = Random(f"after-5D.{seed}")
    for i, kind in enumerate(KINDS):
        name = f"observation-{rng.getrandbits(48):012x}"
        yield {
            "kind": kind,
            "symbol": str((i + side) % 2),
            "flip": side,
            "waves": [project(rng, name, funded=j == 0, calls=2) for j in range(WAVES)],
        }


def arm(c: Data, f: Law, source: Selective) -> Data:
    a = Agent()
    tape = Tape(source)
    waves = [compact(checked(a, t, f, tape)) for t in c["waves"]]
    require(Agent.load(a.export()).version == a.version, "different replay")
    slots = sum(t["study_calls"] for t in waves)
    remote = sum(r["network_slot"] for r in source.history)
    require(len(source.history) == tape.report()["calls"] == slots, "missing proposal")
    for receipt, decision in zip(tape.entries, source.history, strict=True):
        require(decision["key"] == receipt["key"], "wrong evidence")
    rule = waves[0]["tested"]
    transfer = outside(rule, f)
    return {
        "waves": waves,
        "decisions": source.history,
        "hints": tape.entries,
        "billed": remote,
        "slots": slots,
        "review": transfer,
        "exact": bool(transfer and not transfer["errors"] and not any(w["retired"] for w in waves)),
        "gross": sum(t["total"] for t in waves),
        "cost": sum(t["total"] for t in waves) - (slots - remote) * PRICE,
    }


def run(seed: int, side: int, tape: Tape) -> tuple[Data, list[Data]]:
    rows = []
    for c in courses(seed, side):
        f = truth(c["kind"], c["symbol"], c["flip"])
        shape = structural(f)
        require(all(shape.values()), "not a strong new case")
        start = tape.count
        offline = arm(c, f, Selective())
        online = arm(c, f, Selective(tape))
        require(
            not offline["billed"] and tape.count - start == online["billed"], "unexpected request"
        )
        if not online["billed"]:
            require(offline == online, "gratuitous divergence")
        old = cheap = 0
        for wave in c["waves"]:
            w = wave["work"]
            for job in [w["present"], *w["queue"]]:
                p, q = old_cost(job, f)
                old += p
                cheap += q
        more = inspect(f, online["waves"][0]["tested"], tape.entries[start : tape.count])
        require(not online["exact"] or more["exact"], "failed at a longer length")
        rows.append(
            {
                "kind": c["kind"],
                "symbol": c["symbol"],
                "flip": c["flip"],
                "material": digest(c),
                "agent": online,
                "offline": offline,
                "far": more,
                "shape": shape,
                "old": old,
                "cheap": cheap,
                "extra": online["exact"] and not offline["exact"],
            }
        )
    return {
        "cases": len(rows),
        "calls": tape.report(),
        "jobs": sum(1 + len(t["work"]["queue"]) for c in courses(seed, side) for t in c["waves"]),
        "exact": sum(t["agent"]["exact"] for t in rows),
        "offline": sum(t["offline"]["exact"] for t in rows),
        "novel": sum(t["extra"] for t in rows),
        "local_cost": sum(t["offline"]["cost"] for t in rows),
        "cost": sum(t["agent"]["cost"] for t in rows),
        "cheap": sum(t["cheap"] for t in rows),
        "old": sum(t["old"] for t in rows),
        "foregone": sum(not t["agent"]["billed"] for t in rows),
        "changed": sum(
            any(r["source"] == "projection" for r in t["agent"]["decisions"])
            and t["agent"]["exact"]
            for t in rows
        ),
    }, rows
