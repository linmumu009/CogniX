"""Post-score stress test. When can one persistent local mistake change the decision?

Enumerate *possibilities*, not empirical error rates. A costly independent channel
is hypothetical. Neither the selected role nor the fault location enters the policy.
"""

from __future__ import annotations
from collections import Counter, defaultdict
from dataclasses import dataclass
from functools import lru_cache
from itertools import combinations, product

from checks.authority import clients, campaign
from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from scope_agent.decision import Check, plan, settled
from . import roles

FILE = roles.HERE / "noise.json"
QUESTIONS = tuple(clients.EXAMPLES)
FAULTS = (None, *QUESTIONS)
IDS = tuple(range(len(clients.PROFILES)))
PRICES = (1, 3, 6, 10)


@dataclass(frozen=True)
class Design:
    # Nonzero price allows an alternative, reliable check of the same kind.
    admit_fault: bool
    local: bool
    price: int
    budget: int

    def __post_init__(self):
        if (
            type(self.admit_fault) != bool
            or type(self.local) != bool
            or type(self.price) != int
            or type(self.budget) != int
            or not 0 <= self.budget <= 20
            or not 0 <= self.price <= 10
            or not (self.local or self.price)
        ):
            raise ValueError("unsupported stress scenario")


@lru_cache(None)
def universe(design):
    hypotheses = tuple(product(IDS, FAULTS if design.admit_fault else (None,)))
    table = []
    for channel in ("local", "verified"):
        if (channel == "local" and not design.local) or (
            channel == "verified" and not design.price
        ):
            continue
        units = 1 if channel == "local" else design.price
        for q in clients.charter().probes:
            rejects = sum(
                1 << j
                for j, (i, bad) in enumerate(hypotheses)
                if bool(q.rejects & (1 << i)) != (channel == "local" and bad == q.name)
            )
            table.append(Check(channel + "/" + q.name, rejects, units))
    return hypotheses, tuple(table)


@lru_cache(None)
def node(design, fields, live, budget):
    hypotheses, tests = universe(design)
    truth = clients.charter().violations(fields)
    must = sum(1 << j for j, (i, _) in enumerate(hypotheses) if truth & (1 << i))
    possible = sum(1 << i for i in {i for j, (i, _) in enumerate(hypotheses) if live & (1 << j)})
    status = settled(live, must)
    if status != "open":
        return status, possible, None
    selected = plan(tests, live, must, budget, (1 << len(tests)) - 1)
    if selected.index is None:
        return "unresolved", possible, None
    return status, possible, tests[selected.index]


def inquire(design, fields, read):
    fields = tuple(sorted(fields))
    if any(not any(f in w for w in clients.charter().worlds) for f in fields):
        raise ValueError("foreign projection")
    if not clients.charter().complete:
        raise ValueError("no completeness guarantee")
    live = (1 << len(universe(design)[0])) - 1
    budget = design.budget
    trace = []
    while True:
        status, possible, q = node(design, fields, live, budget)
        if q is None:
            return status, possible, tuple(trace), design.budget - budget
        channel, name = q.name.split("/")
        if q.units > budget or any(a[0] == q.name for a in trace):
            raise ValueError("invalid plan")
        response = read(channel, name)
        if type(response) != bool:
            return "unresolved", possible, tuple(trace), design.budget - budget + q.units
        trace.append((q.name, response))
        live &= q.rejects if response else ~q.rejects
        budget -= q.units


@lru_cache(None)
def answer(i, name):
    # Exercise the actual example, independently of the planner's partitions.
    reply = clients.contact(i)("audit", name)
    result = reply.result("audit", name)
    check(type(result) == bool, "invalid client confirmation")
    return result


@lru_cache(None)
def simulate(design, fields, i, bad, shared=False):
    def read(channel, name):
        return answer(i, name) != (name in bad and (channel == "local" or shared))

    return inquire(design, fields, read)


def bound(fields):
    # Omniscient about all six local outputs, still blind to which (if any) is wrong.
    possible = defaultdict(list)
    for i, bad in product(IDS, FAULTS):
        signature = tuple(answer(i, name) != (bad == name) for name in QUESTIONS)
        possible[signature].append(i)
    return sum(
        len(ids)
        for ids in possible.values()
        if len({bool(set(fields) & set(clients.project(clients.PROFILES[i]))) for i in ids}) > 1
    )


def examine(pairs, design, scenarios, shared=False):
    tally = Counter()
    hist = Counter()
    for row, g in pairs:
        if not row["roles"]:
            continue
        fields = tuple(campaign.fields(row["attempts"]["start"]["review"]))
        new = row["attempts"].get("replacement")
        for i, bad in product(IDS, scenarios):
            status, possible, trace, units = simulate(design, fields, i, bad, shared)
            correct = g["assessment"]["start"]["pass"][i]
            if not shared and design.admit_fault and len(bad) <= 1:
                check(possible & (1 << i), "pruned the true client")
            if not bad and not design.admit_fault and design.local:
                actual = row["roles"][i]["ask2"]
                check(
                    (status, possible, units)
                    == (actual["status"], actual["possible"], actual["spent"]),
                    "changed no-fault baseline",
                )
            veto = status == "veto"
            result = "start"
            if veto:
                result = None
                if (
                    new
                    and new.get("confirmed")
                    and "review" in new
                    and not new["review"]["gaps"]
                    and not possible & clients.charter().violations(campaign.fields(new["review"]))
                ):
                    result = "replacement"
            ok = bool(result and g["assessment"][result]["pass"][i])
            uncertain = status not in ("veto", "no_veto")
            if not bad and not design.admit_fault and design.local:
                check(result == row["roles"][i]["ask2"]["outcome"], "different clean release")
            hist[str(units)] += 1
            tally.update(
                n=1,
                good=int(ok),
                bad=int(bool(result) and not ok),
                held=int(not result),
                unsettled=int(uncertain),
                unsettled_good=int(uncertain and correct),
                unsettled_bad=int(uncertain and not correct),
                false_veto=int(veto and correct),
                false_clear=int(not correct and status == "no_veto"),
                missed=int(not correct and not veto),
                lost=int(correct and not ok),
                repairs=int(veto),
                units=units,
                verified=sum(k.startswith("verified/") for k, x in trace),
                local=sum(k.startswith("local/") for k, x in trace),
            )
    check(tally["n"] == tally["good"] + tally["bad"] + tally["held"], "lost outcomes")
    check(tally["units"] == tally["local"] + design.price * tally["verified"], "wrong cost")
    check(tally["unsettled_good"] + tally["unsettled_bad"] == tally["unsettled"], "unsettled roles")
    return {"counts": tally, "costs": hist}


def evaluate():
    pairs, _ = roles.data()
    designs = {
        "trust": Design(False, True, 0, 2),
        "cautious2": Design(True, True, 0, 2),
        "cautious6": Design(True, True, 0, 6),
    }
    for p in PRICES:
        designs["both" + str(p)] = Design(True, True, p, p * 2)
        designs["verified" + str(p)] = Design(True, False, p, p * 2)
    masks = [()] + [(name,) for name in QUESTIONS]
    results = {k: examine(pairs, d, masks) for k, d in designs.items()}
    clean = {k: examine(pairs, d, [()]) for k, d in designs.items()}
    for k, t in results.items():
        z = t["counts"]
        if k != "trust":
            check(not z["false_veto"] and not z["false_clear"], "unsound decision in stated model")
        if designs[k].price:
            check(not z["unsettled"], "unnecessary uncertainty")
    ceiling = sum(
        bound(tuple(campaign.fields(r["attempts"]["start"]["review"])))
        for r, g in pairs
        if r["roles"]
    )
    check(
        results["cautious6"]["counts"]["unsettled"] == ceiling, "did not attain information limit"
    )
    failures = {
        "two_errors": examine(pairs, designs["cautious6"], list(combinations(QUESTIONS, 2))),
        "shared": examine(pairs, designs["both6"], masks, True),
    }
    return {
        "source": text_hash(roles.FILE),
        "unavoidable": ceiling,
        "reliable": clean,
        "zero_or_one": results,
        "assumption_broken": failures,
    }


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    data = evaluate()
    publish_or_check(FILE, data, p.parse_args().create)
    for k, r in {**data["zero_or_one"], **data["assumption_broken"]}.items():
        print(k, dict(r["counts"]))
