"""Select an affordable experiment design after a context-dependent contradiction.

Composes with the sealed agent through its public interface. There is no hidden
oracle or alternate acceptance path. The only possible change is to forgo
certain authorized lengths before committing the next study.
"""

from __future__ import annotations

from copy import deepcopy
from itertools import combinations

from concepts.task import Task
from discovery.agent import Agent, FORMAT
from discovery.doubt import Order
from discovery.features import Rule, load_expr
from discovery.record import Data, digest


def previous(owner: Agent) -> tuple[Data, Data] | None:
    history = owner.export()
    events = history["events"]
    if not events or "brief" not in events[-1]:
        return None
    last = events.pop()
    head = digest(FORMAT)
    for event in events:
        head = digest([head, event])
    prior = Agent.load({**history, "tip": head})
    return last["brief"]["work"], prior.begin(last["brief"], last["receipts"]).result()


def clues(work: Data, out: Data, old: Rule, domain: int) -> dict[int, int]:
    """Locations whose bit or complement agrees with every observed forecast error."""
    records = []
    for i, (t, r) in enumerate(
        zip([work["present"], *work["queue"]], [out["delivery"], *out["queue"]], strict=True)
    ):
        inputs = {v["id"]: v["x"] for v in t["items"]}
        for item, y in r["readings"] + ([] if i else out["probes"]):
            x = inputs[item]
            records.append((x, old.predict(x) ^ y))
    if len({miss for x, miss in records}) < 2:
        return {}
    n = min(domain, min(len(x) for x, miss in records))
    options = {}
    for j in range(1, n + 1):
        for p in (j, -j):
            signs = {int(x[p - 1 if p > 0 else p]) ^ miss for x, miss in records}
            if len(signs) == 1:
                options[p] = signs.pop()
    return options


def design(rule: Rule, positions: list[int], allowed: list[int], budget: int) -> list[int]:
    """The old prediction and each implicated context must vary independently."""
    domain = [n for n in sorted(allowed) if rule.minimum <= n <= 7]
    support: dict[int, dict[int, set[tuple[int, str]]]] = {}
    for n in domain:
        support[n] = {j: set() for j in positions}
        for i in range(1 << n):
            x = format(i, f"0{n}b")
            y = rule.predict(x)
            for j in positions:
                support[n][j].add((y, x[j - 1 if j > 0 else j]))
    for a, b, c in sorted(combinations(domain, 3), key=lambda t: sum(1 << n for n in t)):
        if sum(1 << n for n in [a, b, c]) > budget:
            break
        if all(len(support[a][j] | support[b][j]) == len(support[c][j]) == 4 for j in positions):
            return [a, b, c, *sorted(n for n in allowed if n > c)]
    return []


def saving_bound(old: Rule, position: int, invert: int, work: Data) -> int | None:
    """Best conceivable saving if this particular account of the change is true."""
    total = 0
    for row in [work["present"], *work["queue"]]:
        t = Task.read(row)
        if min(len(x) for x in t.words) < max(old.minimum, abs(position)):
            return None
        if t.threshold is None:
            continue
        bits = tuple(
            old.predict(x) ^ int(x[position - 1 if position > 0 else position]) ^ invert
            for x in t.words
        )
        price = Order.build(t, None).price(t, bits, False)
        goal = int(sum(bits) >= t.threshold)
        needed = t.threshold if goal else len(t.ids) - t.threshold + 1
        oracle = sum(sorted(cost for cost, y in zip(t.costs, bits) if y == goal)[:needed])
        total += price - oracle
    return total


def schedule(owner: Agent, request: Data, *, economize: bool = True) -> Data:
    state = owner.begin(request).result()
    brief = deepcopy(request)
    info: Data = {
        "brief": brief,
        "parent": owner.version,
        "request": digest(request),
        "positions": [],
        "reason": "no_new_study",
    }
    if state["study_reason"] != "funded":
        return info
    last = previous(owner)
    info["reason"] = "no_related_contradiction"
    if last is None:
        return info
    work, out = last
    if not (
        out["retired"]
        and out["tested"]
        and work["present"]["criterion"] == brief["work"]["present"]["criterion"]
    ):
        return info
    rule = Rule(
        tuple(load_expr(e) for e in out["tested"]["features"]), tuple(out["tested"]["table"])
    )
    g = brief["study"]
    explanations = clues(work, out, rule, min(g["widths"]))
    positions = list(explanations)
    info.update(positions=positions, reason="no_local_explanation")
    if positions:
        bound = min(g["budget"], state["opportunity_ceiling"] - 1)
        proposal = design(rule, positions, g["widths"], bound)
        if not proposal:
            info["reason"] = "no_affordable_cover"
        elif proposal != sorted(g["widths"]):
            g["widths"] = proposal
            info["reason"] = "changed_lengths"
        else:
            info["reason"] = "already_covered"
        if proposal:
            fee = sum(1 << n for n in proposal[:3])
            bounds = [
                saving_bound(rule, j, sign, brief["work"]) for j, sign in explanations.items()
            ]
            info.update(complete_cost=fee, conditional_bounds=bounds)
            if economize and all(b is not None and b <= fee for b in bounds):
                g.update(widths=[], calls=0, budget=0)
                info["reason"] = "insufficient_return"
    return info
