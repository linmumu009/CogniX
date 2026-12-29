"""Small reference solvers. Deliberately independent of the production primitives."""

from __future__ import annotations

from functools import lru_cache
from itertools import combinations, permutations, product
from math import inf
from typing import Any, Iterable

Data = dict[str, Any]


def require(ok: object, why: str) -> None:
    if not ok:
        raise AssertionError(why)


def verify_review(task: Data, out: Data) -> None:
    rows = task["records"]
    if any(r.get("ok") is None for r in rows):
        require(out["status"] == "unknown" and "errors" not in out, "incomplete labels")
        return
    acts = task["actions"]

    def keys(cols: list[str]) -> list[str]:
        return ["".join(row["x"][task["fields"].index(c)] for c in cols) for row in rows]

    def errors(table: dict[str, str], xs: list[str]) -> int:
        return sum(table[k] not in row["ok"] for k, row in zip(xs, rows))

    def optimal(xs: list[str]) -> int:
        states = sorted(set(xs))
        return min(
            errors(dict(zip(states, decisions)), xs)
            for decisions in product(acts, repeat=len(states))
        )

    focus = task["focus"]
    current = keys(focus)
    known = [
        errors(task["policy"], current),
        optimal(current),
        optimal(keys(task["fields"])),
        sum(not r["ok"] for r in rows),
    ]
    gaps = {
        "rule": known[0] - known[1],
        "representation": known[1] - known[2],
        "observation": known[2] - known[3],
        "capability": known[3],
    }
    require(out["errors"] == known and out["gaps"] == gaps, "mistake accounting")
    require(out["status"] == ("gap" if known[0] else "enough"), "review status")
    qs = out["questions"]
    require(sorted(q["kind"] for q in qs) == sorted(k for k in gaps if gaps[k]), "directions")
    require(
        [q["gap"] for q in qs] == sorted((n for n in gaps.values() if n), reverse=True), "priority"
    )
    by_id = {r["id"]: r for r in rows}
    for q in qs:
        k = q["kind"]
        require(q["gap"] == gaps[k], "wrong size")
        if k == "rule":
            subset = [r for v, r in zip(current, rows) if v == q["view"]]
            require(
                subset and task["policy"][q["view"]] == q["before"] and q["alternative"] in acts,
                "unavailable rule",
            )
            for label, action in (("before", "before"), ("after", "alternative")):
                require(
                    q["failed_" + label] == [r["id"] for r in subset if q[action] not in r["ok"]],
                    "counterfactual losses",
                )
            require(len(q["failed_after"]) < len(q["failed_before"]), "no local improvement")
        elif k == "representation":
            extra = q["add"]
            require(
                not set(extra).intersection(focus) and optimal(keys(focus + extra)) == known[2],
                "ineffective representation",
            )
            for d in range(len(extra)):
                for smaller in combinations(set(task["fields"]) - set(focus), d):
                    require(optimal(keys(focus + list(smaller))) > known[2], "redundant fields")
            for g in q["groups"]:
                records = [r for r in rows if r["x"] == g["x"]]
                require(records and [r["id"] for r in records] == g["records"], "wrong support")
                require(
                    all(z == q["view"] for z, r in zip(current, rows) if r in records),
                    "different views",
                )
                losses = {a: sum(a not in r["ok"] for r in records) for a in acts}
                require(
                    set(g["best"]) == {a for a in acts if losses[a] == min(losses.values())},
                    "wrong best choices",
                )
            minimal([g["best"] for g in q["groups"]], acts)
        elif k == "observation":
            cluster = [by_id[r] for r in q["records"]]
            require(all(r["ok"] and r["x"] == q["x"] for r in cluster), "not an observation gap")
            minimal([r["ok"] for r in cluster], acts)
        else:
            require(q["records"] == [r["id"] for r in rows if not r["ok"]], "action gap")


def minimal(sets: list[list[str]], actions: list[str]) -> None:
    for i in range(-1, len(sets)):
        usable = any(all(j == i or a in s for j, s in enumerate(sets)) for a in actions)
        require(usable == (i != -1), "not an inclusion-minimal witness")


def verify_memory(task: Data, out: Data) -> None:
    rows = task["records"]
    n, lost = len(task["fields"]), task["lost"]
    by_id = {r["id"]: r for r in rows}
    for witness in out["conflicts"]:
        conflict = [by_id[i] for i in witness["records"]]
        require(len(witness["lost"]) == lost, "erasure count")
        require(witness["inputs"] == sorted({r["x"] for r in conflict}), "input mismatch")
        for i, key in enumerate(task["fields"]):
            if key not in witness["lost"]:
                require(len({r["x"][i] for r in conflict}) == 1, "readable difference")
        minimal([r["ok"] for r in conflict], task["actions"])

    if lost == n:
        # Enumerate decoders rather than search for an encoding.
        def can_decode(count: int) -> bool:
            return any(
                all(any(a in r["ok"] for a in acts) for r in rows)
                for acts in product(task["actions"], repeat=count)
            )

        want = "enough" if can_decode(1) else "split" if can_decode(2) else "impossible"
    else:
        # Only used for full cubes, distinct required actions.
        require(
            len(rows) == 2**n
            and len({r["x"] for r in rows}) == len(rows)
            and all(len(r["ok"]) == 1 for r in rows)
            and len({r["ok"][0] for r in rows}) == len(rows),
            "not a full cube",
        )
        want = "split" if lost == 1 else "impossible"
    require(out["status"] == want, "wrong memory requirement")
    require(bool(out["conflicts"]) == (want != "enough"), "missing or spurious conflict")
    if want != "split":
        return
    tags = out["question"]["tags"]
    require(set(tags) == {r["x"] for r in rows} and set(tags.values()) == {0, 1}, "bad bit")
    for kept in combinations(range(n), n - lost):
        decoder: dict[Any, set[str]] = {}
        for r in rows:
            key = tags[r["x"]], tuple(r["x"][j] for j in kept)
            decoder.setdefault(key, set(task["actions"])).intersection_update(r["ok"])
        require(all(decoder.values()), "no decoder")


@lru_cache(maxsize=5)
def hypotheses(n: int) -> tuple[set[frozenset[str]], set[frozenset[str]]]:
    rows = [format(i, f"0{n}b") for i in range(2**n)]
    base = {frozenset(x for x in rows if x[i] == x[j]) for i, j in permutations(range(n), 2)}
    base |= {
        frozenset(x for x in rows if x[i] == "0" and x[j] == "1")
        for i, j in permutations(range(n), 2)
    }
    return base, {p & q for p in base for q in base}


class Reference:
    """Enumerate a decision tree by splitting sets of accepting rows."""

    def __init__(self, task: Data):
        n = len(task["fields"])
        self.domain = {format(x, f"0{n}b") for x in range(2**n)}
        self.targets = set(task.get("targets", self.domain))
        self.allowed = self.domain - set(task.get("blocked", ()))
        self.cost = {x: task.get("prices", {}).get(x, 1) for x in self.allowed}
        base, all_rules = hypotheses(n)
        self.base = base
        self.all_rules = all_rules
        self.worlds = self.fits(all_rules, task["seen"])
        self.minimum = lru_cache(maxsize=None)(self._solve)

    @staticmethod
    def fits(worlds: Iterable[frozenset[str]], seen: dict[str, int]) -> frozenset[frozenset[str]]:
        return frozenset(w for w in worlds if all((x in w) == bool(v) for x, v in seen.items()))

    def common(self, worlds) -> bool:
        return len({w & self.targets for w in worlds}) == 1

    def _solve(self, worlds) -> float:
        if self.common(worlds):
            return 0
        best = inf
        for x in sorted(self.allowed):
            if self.cost[x] >= best:
                continue
            yes = frozenset(w for w in worlds if x in w)
            if yes and yes != worlds:
                best = min(best, self.cost[x] + max(self.minimum(yes), self.minimum(worlds - yes)))
        return best

    def greedy(self, worlds) -> float:
        if self.common(worlds):
            return 0
        per_input = {x: sum(x in w for w in worlds) for x in self.allowed}
        choices = [x for x, k in per_input.items() if 0 < k < len(worlds)]
        if not choices:
            return inf
        x = min(choices, key=lambda y: (abs(len(worlds) - 2 * per_input[y]), self.cost[y], y))
        yes = frozenset(w for w in worlds if x in w)
        return self.cost[x] + max(self.greedy(yes), self.greedy(worlds - yes))
