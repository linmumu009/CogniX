"""Post-hoc coverage check outside the sealed study. No access to any model."""

from __future__ import annotations

from collections import Counter, deque
from copy import deepcopy
from dataclasses import dataclass
from itertools import product
import json
from random import Random
import sys
from typing import Iterator

from concepts import Book, Episode
from .concepts.cases import CRITERION, FAMILIES, Data, card, law, weighted
from .concepts.formation import independent
from .concepts.oracle import check_result, exercise, require
from .concepts.study import digest

COUNT = 48
ALLOWANCE = 64


@dataclass(frozen=True)
class World:
    zero: tuple[int, ...]
    one: tuple[int, ...]
    outputs: tuple[int, ...]

    def read(self, x: str) -> int:
        s = 0
        for c in x:
            s = (self.zero if c == "0" else self.one)[s]
        return self.outputs[s]

    def counterexample(self, m: Data, minimum: int) -> str | None:
        """Reachable product states after at least minimum symbols, including arbitrarily long words."""
        todo = deque([(0, m["start"], "")])
        seen = set()
        while todo:
            s, t, x = todo.popleft()
            key = (s, t, min(len(x), minimum))
            if key in seen:
                continue
            seen.add(key)
            if len(x) >= minimum and self.outputs[s] != m["output"][t]:
                return x
            for bit, link in enumerate((self.zero, self.one)):
                todo.append((link[s], m["next"][t][bit], x + str(bit)))
        return None


def worlds() -> Iterator[tuple[str, World]]:
    # Enumerate raw transitions independently. Even two machines of three states
    # have at most six states in their disjoint union. Output refinement can
    # separate inequivalent states in at most four steps, plus the first symbol
    # when ignoring the empty word. Check the finite quotient a second way.
    words = [bin(i)[3:] for i in range(2, 64)]
    all_laws: dict[tuple[int, ...], World] = {}
    for n in range(1, 4):
        for links in product(range(n), repeat=2 * n):
            a, b = links[:n], links[n:]
            if any(a[b[s]] != b[a[s]] for s in range(n)):
                continue
            for out in product(range(2), repeat=n):
                w = World(a, b, out)
                all_laws.setdefault(tuple(map(w.read, words)), w)
    require(set(all_laws) == {s[1:] for s in independent()}, "incomplete positive-width catalogue")
    original = {
        tuple(law({"family": f, "symbol": v, "flip": z}, x) for x in words)
        for f, v, z in product(FAMILIES, "01", (0, 1))
    }
    require(original <= all_laws.keys(), "missing study family")
    for behavior, world in sorted(all_laws.items()):
        varies = any(
            len({world.read("0" * i + "1" * (n - i)) for i in range(n + 1)}) > 1
            for n in range(8, 15)
        )
        if behavior in original:
            require(varies, "unexpected flat study law")
            yield "study", world
        else:
            yield ("other_varying" if varies else "other_flat"), world


def jobs() -> dict[str, list[Data]]:
    """Two workloads with identical public prices, IDs, lengths and goals."""
    rng = Random("concept-coverage-v1")
    bits = Random("concept-coverage-fair-bits-v1")
    uniform: list[Data] = []
    fair: list[Data] = []
    for i in range(COUNT):
        n, size = rng.randint(8, 14), rng.randint(16, 24)
        need = (1, size, 2, size - 1, size // 2, 1)[i % 6]
        t = card(rng, n, [weighted(rng, n, rng.randrange(n + 1)) for _ in range(size)], need)
        uniform.append(t)
        u = deepcopy(t)
        for r in u["items"]:
            r["x"] = "".join(bits.choices("01", k=n))
        fair.append(u)
    return {"uniform_count": uniform, "fair_bits": fair}


def cold_cost(w: World, tasks: list[Data]) -> int:
    total = 0
    for t in tasks:
        y = [w.read(r["x"]) for r in t["items"]]
        blank, _ = exercise(t, y.__getitem__)
        check_result(t, blank["paid"], blank["verdict"], y)
        total += blank["verdict"]["spent"]
    return total


def follow(w: World, tasks: list[Data], minimum: int, cold: int) -> Data:
    b = Book()
    delivery = research = withdrawals = 0
    approvals: list[Data] = []
    for i, t in enumerate(tasks, 1):
        trial = Episode(b, t, widths=list(range(minimum, 8)), budget=ALLOWANCE - research)
        lookup = {r["id"]: r for r in t["items"]}
        paid: dict[str, int] = {}
        spent = extra = 0
        while (state := trial.decide())["status"] == "ask":
            q = state["question"]
            x = q["input"]
            if state["channel"] == "delivery":
                row = lookup[q["item"]]
                require(not extra and row["id"] not in paid and row["x"] == x, "bad job request")
                spent += row["cost"]
                value = w.read(x)
                paid[row["id"]] = value
            else:
                require(minimum <= len(x) <= 7 and q["cost"] == 1, "unlicensed experiment")
                extra += 1
                require(research + extra <= ALLOWANCE, "study overdraft")
                value = w.read(x)
            trial.receive({"ticket": q["ticket"], "value": value})
        report = trial.result()
        out = report["delivery"]
        check_result(t, paid, out, [w.read(r["x"]) for r in t["items"]])
        require(spent == out["spent"] and extra == report["research_spent"], "incorrect charges")
        delivery += spent
        research += extra
        withdrawals += int(out["binding"]["state"] == "withdrawn")
        b = trial.completed()
        m = b.inspect(CRITERION)
        if m["state"] == "tested" and (not approvals or approvals[-1]["epoch"] != m["epoch"]):
            approvals.append(
                {
                    "job": i,
                    "epoch": m["epoch"],
                    "id": m["program"]["id"],
                    "positive_error": w.counterexample(m["program"], 1),
                    "domain_error": w.counterexample(m["program"], minimum),
                }
            )
    final = b.inspect(CRITERION)
    require(Book.load(b.export()).inspect(CRITERION) == final, "unreplayable learning")
    return {
        "state": final["state"],
        "withdrawals": withdrawals,
        "approvals": approvals,
        "cold": cold,
        "delivery": delivery,
        "research": research,
        "net": cold - delivery - research,
        "tip": b.version,
    }


def totals(rows: list[Data]) -> Data:
    tests = [a for r in rows for a in r["approvals"]]
    return {
        "workloads": len(rows),
        "tasks": len(rows) * COUNT,
        "states": dict(Counter(r["state"] for r in rows)),
        "tested_epochs": len(tests),
        "wrong_any_positive": sum(a["positive_error"] is not None for a in tests),
        "wrong_from_minimum": sum(a["domain_error"] is not None for a in tests),
        "positive_net": sum(r["net"] > 0 for r in rows),
        "negative_net": sum(r["net"] < 0 for r in rows),
        **{
            k: sum(r[k] for r in rows)
            for k in ("withdrawals", "cold", "delivery", "research", "net")
        },
        "digest": digest(rows),
    }


def run() -> Data:
    laws = list(worlds())
    cards = jobs()
    result: Data = {"catalogue": dict(Counter(k for k, _ in laws)), "material": digest(cards)}
    for kind, tasks in cards.items():
        cells: dict[tuple[int, str], list[Data]] = {}
        for label, w in laws:
            cold = cold_cost(w, tasks)
            for width in (2, 1):
                r = follow(w, tasks, width, cold)
                cells.setdefault((width, label), []).append(r)
        result[kind] = {
            f"from_{width}": {
                label: totals(group) for (lo, label), group in cells.items() if lo == width
            }
            for width in (2, 1)
        }
        print("Checked", kind, file=sys.stderr, flush=True)
    return result


if __name__ == "__main__":
    print(json.dumps(run(), indent=2, sort_keys=True))
