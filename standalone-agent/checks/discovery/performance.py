"""Model-assisted induction, matched ablations, blind transfer and composition."""

from __future__ import annotations

from copy import deepcopy
from itertools import product, combinations
from random import Random
from typing import Any

from concepts import Book
from discovery.agent import Agent
from discovery.operate import Proposer
from discovery.record import Data, digest, reply
from ..concepts.oracle import require
from .oracle import checked, compact, due
from .worlds import Law, RELATIONS, courses, environment, project


class Tape:
    """Reuse only exact questions in their original order. No free text or credentials."""

    def __init__(self, provider: Proposer | None = None, saved: list[Data] | None = None):
        self.live = provider
        self.entries = [] if saved is None else deepcopy(saved)
        self.count = 0

    def ask(self, task: str, ticket: str, rows: list[list[Any]]) -> Data:
        key = digest([task, ticket, rows])
        if self.live is None:
            require(
                self.count < len(self.entries)
                and self.entries[self.count]["key"] == key
                and self.entries[self.count]["rows"] == digest(rows),
                "different proposal request",
            )
            value = reply(self.entries[self.count]["result"])
        else:
            value = reply(self.live.ask(task, ticket, rows))
            self.entries.append({"key": key, "rows": digest(rows), "result": value})
        self.count += 1
        return deepcopy(value)

    def report(self) -> Data:
        require(self.count == len(self.entries), "unused proposal")
        answers = [e["result"] for e in self.entries]
        return {
            "calls": len(answers),
            "usable": sum(bool(r.get("proposals")) for r in answers),
            "errors": [r["error"] for r in answers if "error" in r],
            "missing_usage": sum(
                "input_tokens" not in r or "output_tokens" not in r for r in answers
            ),
            **{
                k: sum(r.get(k, 0) for r in answers)
                for k in ("input_tokens", "output_tokens", "ms")
            },
            "digest": digest(self.entries),
        }


def compile_ref(expr: Any) -> tuple[int, Any]:
    """Independent interpreter, compile to functions on strings and their reversals."""
    if type(expr) is int:
        return 0, lambda x, z, s: x[expr - 1] == "1" if expr > 0 else z[-expr - 1] == "1"
    if isinstance(expr, str):
        j = int(expr[1]) - 1
        return j + 1, lambda x, z, s: (x if expr[0] == "i" else z)[s + j] == "1"
    op, *children = expr
    d, a = compile_ref(children[0])
    if op in ("any", "all", "odd"):

        def fold(x: str, z: str, s: int) -> bool:
            votes = [a(x, z, i) for i in range(len(x) + 1 - d)]
            return {
                "any": True in votes,
                "all": False not in votes,
                "odd": votes.count(True) % 2 == 1,
            }[op]

        return 0, fold
    if op == "not":
        return d, lambda x, z, s: not a(x, z, s)
    e, b = compile_ref(children[1])
    return (
        max(d, e),
        lambda x, z, s: {
            "and": a(x, z, s) and b(x, z, s),
            "or": a(x, z, s) or b(x, z, s),
            "xor": a(x, z, s) != b(x, z, s),
        }[op],
    )


def reference(description: Data) -> Law:
    cs = [compile_ref(e)[1] for e in description["features"]]

    def predict(x: str) -> int:
        bits = "".join("1" if c(x, x[::-1], 0) else "0" for c in cs)
        return int(description["table"][int(bits, 2)])

    return predict


def outside(rule: Data | None, f: Law) -> Data | None:
    if not rule:
        return None
    predict = reference(rule)
    errors = 0
    witness = None
    for n in (11, 12, 13):
        for i in range(1 << n):
            x = format(i, f"0{n}b")
            if predict(x) != f(x):
                errors += 1
                witness = witness or x
    return {"checked": 14336, "errors": errors, "first": witness}


def old_cost(t: Data, f: Law) -> tuple[int, int]:
    # Both blank baselines get the same public input. Neither pays to study.
    empty = Book().start(t)
    while (q := empty.decide())["status"] == "ask":
        k = q["question"]
        x = next(r["x"] for r in t["items"] if r["id"] == k["item"])
        empty.receive({"ticket": k["ticket"], "value": f(x)})
    p = q["spent"]
    ys = []
    cost = 0
    for row in sorted(t["items"], key=lambda r: r["cost"]):
        cost += row["cost"]
        ys.append(f(row["x"]))
        if due(t, ys) is not None:
            break
    require(
        due(t, ys) == q["answer"] == due(t, [f(r["x"]) for r in t["items"]]), "wrong blank verdict"
    )
    return p, cost


def structural(f: Law) -> Data:
    """Can count or any small subset of positions explain the seed rows?"""
    words = [x for n in (4, 5) for x in map("".join, product("01", repeat=n))]

    def fails(groups: list[Any], items: list[str]) -> bool:
        return len(set(zip(groups, map(f, items)))) > len(set(groups))

    collisions = True
    for n in (4, 5):
        same = [w for w in words if len(w) == n]
        collisions &= all(
            fails([(w if i is None else w[:i] + w[i + 1 :]).count("1") for w in same], same)
            for i in (None, *range(n))
        )
    positions = tuple(range(4)) + tuple(range(-4, 0))
    positional = all(
        fails([tuple(w[i] for i in idx) for w in words], words)
        for idx in combinations(positions, 3)
    )
    return {"count_conflict": collisions, "three_position_conflict": positional}


def assess(c: Data, tape: Tape) -> tuple[Data, Agent]:
    f = environment(c["family"], c["symbol"], c["invert"])
    a = Agent()
    alone = Agent()
    runs = []
    local = []
    old = cheap = 0
    start = tape.count
    for job in c["waves"]:
        before = tape.count
        actual = checked(a, job, f, tape)
        require(actual["study_calls"] == tape.count - before, "hidden calls")
        runs.append(compact(actual))
        control = deepcopy(job)
        control["study"]["calls"] = 0
        local.append(compact(checked(alone, control, f)))
        work = job["work"]
        for item in [work["present"], *work["queue"]]:
            p, q = old_cost(item, f)
            old += p
            cheap += q
    require(Agent.load(a.export()).version == a.version, "ledger did not replay")
    require(Agent.load(alone.export()).version == alone.version, "control did not replay")
    rule = runs[0]["tested"]
    result = outside(rule, f)
    verified = bool(result and not result["errors"] and not any(r["retired"] for r in runs))
    return {
        "family": c["family"],
        "symbol": c["symbol"],
        "invert": c["invert"],
        "material": digest(c),
        "structural": structural(f),
        "runs": runs,
        "without_model": local,
        "blank_c": old,
        "cheap": cheap,
        "calls": tape.count - start,
        "exact": verified,
        "transfer": result,
        "cost": sum(r["total"] for r in runs),
        "local_cost": sum(r["total"] for r in local),
        "local_exact": outside(local[0]["tested"], f)
        == {"checked": 14336, "errors": 0, "first": None},
    }, a


def reuse(seed: int, c: Data, agent: Agent) -> Data:
    # Force a different meaning. An inherited feature can be proposed, but its
    # old table cannot be a certificate or a substitute for fresh validation.
    rng = Random(f"reuse.{seed}.{c['family']}")
    parent = environment(c["family"], c["symbol"], c["invert"])

    def f(x: str) -> int:
        return parent(x) ^ int(x[-1])

    t = project(rng, "changed-criterion", funded=True, calls=0)
    r = checked(Agent.load(agent.export()), t, f)
    blank = checked(Agent(), t, f)
    require(not r["study_calls"] and not blank["study_calls"], "model in reuse check")
    test = outside(r["tested"], f)
    return {
        "used": r["origin"],
        "tested": r["tested"],
        "new_cost": r["total"],
        "blank": blank["total"],
        "transfer": test,
        "new": bool(
            test
            and not test["errors"]
            and not r["retired"]
            and not blank["tested"]
            and "library" in r["origin"]
            and len(r["origin"]) > 1
        ),
    }


def recover(seed: int, c: Data, agent: Agent) -> Data:
    """A sudden reversal, followed by a funded, model-free opportunity to revise."""
    rng = Random(f"reversal.{seed}.{c['family']}")
    key = c["waves"][0]["work"]["present"]["criterion"]
    a = Agent.load(agent.export())
    parent = environment(c["family"], c["symbol"], c["invert"])

    def changed(x: str) -> int:
        return 1 - parent(x)

    conflict = checked(a, project(rng, key, funded=False, count=6), changed)
    require(
        conflict["retired"]
        and conflict["delivery"]["conflicts"]
        and not conflict["probes"]
        and not any(w["use"] for w in conflict["queue"]),
        "failed to withdraw on reversal",
    )
    unfunded = checked(a, project(rng, key, funded=False, count=3), changed)
    require(
        not unfunded["tested"] and not unfunded["study_cost"], "premature reuse after contradiction"
    )
    retest = checked(a, project(rng, key, funded=True, calls=0, count=16), changed)
    result = outside(retest["tested"], changed)
    success = bool(
        result and not result["errors"] and not retest["retired"] and retest["study_cost"]
    )
    require(
        not retest["study_calls"] and retest["study_reason"] == "funded",
        "reversal was not independent",
    )
    require(Agent.load(a.export()).version == a.version, "failed to replay withdrawal")
    return {
        "first": conflict["delivery"]["conflicts"][0],
        "withdrawn": conflict["retired"],
        "unfunded": unfunded["study_reason"],
        "learned": compact(retest),
        "transfer": result,
        "recovered": success,
        "jobs": 25,
        "cost": sum(r["total"] for r in (conflict, unfunded, retest)),
    }


def batch(seed: int, side: int, tape: Tape) -> tuple[Data, list[Data]]:
    rows = []
    for c in courses(seed, side):
        entry, a = assess(c, tape)
        if c["family"] in RELATIONS:
            entry["reuse"] = reuse(seed, c, a)
            if entry["exact"]:
                entry["recovery"] = recover(seed, c, a)
        rows.append(entry)
    novel = [r for r in rows if r["family"] in RELATIONS]
    ordinary = [r for r in rows if r["family"] not in RELATIONS]
    require(
        all(r["exact"] and not r["calls"] for r in ordinary),
        "unnecessary proposal or loss on local controls",
    )
    for r in novel:
        require(all(r["structural"].values()), "weak novelty controls")
    summary = {
        "jobs": sum(
            len(c["waves"]) * (1 + len(c["waves"][0]["work"]["queue"])) for c in courses(seed, side)
        ),
        "model": tape.report(),
        "new_exact": sum(r["exact"] and not r["local_exact"] and r["calls"] > 0 for r in novel),
        "local_exact": sum(r["local_exact"] for r in novel),
        "composed": sum(r["reuse"]["new"] for r in novel),
        "recovered": sum(r.get("recovery", {}).get("recovered", False) for r in novel),
        "retired": sum(s["retired"] for r in rows for s in r["runs"]),
        "study": sum(s["study_cost"] for r in rows for s in r["runs"]),
        "audit": sum(s["audit_spent"] for r in rows for s in r["runs"]),
        **{k: sum(r[k] for r in rows) for k in ("cost", "local_cost", "blank_c", "cheap")},
    }
    return summary, rows
