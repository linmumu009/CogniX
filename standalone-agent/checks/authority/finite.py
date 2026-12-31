"""Complete finite contrasts. Synthetic fault scenarios are never combined with live scores."""
from __future__ import annotations
from collections import Counter
from dataclasses import replace
from functools import lru_cache
from itertools import product

from checks.engineering.ledger import check
from discovery.record import digest
from scope_agent.confirmation import Source, Confirm
from scope_agent.decision import clarify, plan
from .clients import charter, contact, PROFILES
from .lab import FIELDS


def all_facts():
    for flags in product([False, True], repeat=len(FIELDS)):
        yield {k: digest(k) for k, on in zip(FIELDS, flags) if on}


def opposite(sensor, active=True):
    def swapped(binding, name):
        a = sensor(binding, name)
        return replace(a, rejects=not a.rejects, replay=not a.replay) if active else a

    return swapped


@lru_cache(None)
def reference(keys, alive, budget):
    """Independent solver on Python tuples of possible role IDs, no bit masks or DP table reuse."""
    outcomes = [bool(set(keys) & set(charter().worlds[i])) for i in alive]
    if len(set(outcomes)) == 1:
        return len(alive), 0, 0
    if not budget:
        return 0, 0, 0
    options = [(0, 0, 0)]
    for q in charter().probes:
        rejected = tuple(i for i in alive if contact(i)("ref", q.name).rejects)
        accepted = tuple(i for i in alive if i not in rejected)
        if not rejected or not accepted or budget < q.units:
            continue
        a = reference(keys, rejected, budget - q.units)
        b = reference(keys, accepted, budget - q.units)
        options.append((a[0] + b[0], a[1] + b[1] + len(alive) * q.units, max(a[2], b[2]) + q.units))
    return min(options, key=lambda r: (-r[0], r[1], r[2]))


def totals():
    c = charter()
    primary = {str(i): Counter() for i in range(7)}
    stress = {
        name: Counter()
        for name in (
            "unavailable",
            "unstable",
            "incomplete",
            "one_wrong",
            "two_unresolved",
            "three_sources",
            "coherent_error",
        )
    }
    for facts in all_facts():
        for budget in range(7):
            best = plan(c.probes, c.all, c.violations(facts), budget, (1 << len(c.probes)) - 1)
            goal = reference(tuple(facts), tuple(range(len(c.worlds))), budget)
            check((best.resolved, best.cost_sum, best.worst) == goal, "suboptimal probe choice")
            costs = []
            resolved = 0
            for i, w in enumerate(c.worlds):
                r = clarify(c, facts, "fixture", contact(i), budget)
                should = bool(set(w) & set(facts))
                check(r["spent"] <= budget and r["possible"] & (1 << i), "true role eliminated")
                if r["verdict"] != "unresolved":
                    resolved += 1
                    check(should == r["veto"], "unsound decision")
                costs.append(r["spent"])
            check((resolved, sum(costs), max(costs)) == goal, "planning and execution disagree")
            primary[str(budget)].update(n=len(costs), resolved=resolved, spent=sum(costs))
            primary[str(budget)]["max"] = max([primary[str(budget)]["max"], *costs])
        for i, w in enumerate(c.worlds):
            target = bool(set(w) & set(facts))
            caller = contact(i)

            def unavailable(b, n):
                return replace(caller(b, n), control=False)

            def unstable(b, n):
                a = caller(b, n)
                return replace(a, replay=not a.rejects)

            def count(label, world, fn, costs=None):
                r = clarify(world, facts, "fixture", fn, 6)
                unresolved = r["verdict"] not in ("veto", "no_veto")
                stress[label].update(
                    n=1,
                    spent=r["spent"] if costs is None else len(costs),
                    unresolved=int(unresolved),
                    false_veto=int(not target and r["veto"]),
                    missed=int(target and not r["veto"]),
                    wrong_clear=int(target and r["verdict"] == "no_veto"),
                )

            count("unavailable", c, unavailable)
            count("unstable", c, unstable)
            count("incomplete", replace(c, complete=False), caller)
            count("one_wrong", c, opposite(caller))
            two = Confirm((Source("A", opposite(caller)), Source("B", caller)), 12)
            count("two_unresolved", c, two, two.log)
            for broken in range(3):
                independent = Confirm(
                    tuple(Source(str(j), opposite(caller, j == broken)) for j in range(3)), 18
                )
                count("three_sources", c, independent, independent.log)
            # All checks operate under the same wrong profile. Repetition cannot rescue it.
            wrong = contact(len(PROFILES) - 1 - i)
            shared = Confirm(tuple(Source(str(j), wrong) for j in range(3)), 18)
            count("coherent_error", c, shared, shared.log)
    for label in ("unavailable", "unstable", "incomplete", "two_unresolved", "three_sources"):
        check(
            not stress[label]["false_veto"] and not stress[label]["wrong_clear"], "unsafe fallback"
        )
    check(not stress["three_sources"]["missed"], "failure to recover")
    return {"planning": primary, "stress": stress}
