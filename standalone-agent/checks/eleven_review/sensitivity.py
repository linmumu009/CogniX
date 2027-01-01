"""Counterfactual inquiry on frozen forecasts, never on invented model replies."""
from __future__ import annotations
from argparse import ArgumentParser
from collections import Counter
from itertools import permutations
from math import factorial
from discovery.record import encode, digest
from deliberation.choice import POLICIES
from deliberation.loop import Forecast, investigate
from checks.engineering.ledger import check
from checks.eleven.campaign import archive, schedule, BUDGET
from checks.tenth_review.account import publish
from .analysis import checked
from .audit import HERE

PATH = HERE / "sensitivity.json"


def run(task, slate, source, arm, credit, good):
    forecasts = {f.version: f for f in slate}
    columns = {encode(q.point): i for i, q in enumerate(task.offers)}

    def repeat(version, points):
        return [forecasts[version].public[0], forecasts[version].cells[columns[encode(points[1])]]]

    d = investigate(task, slate, arm, credit, source, repeat)
    return d, dict(
        ok=int(d["chosen"] in good),
        held=int(not d["chosen"]),
        wrong=int(bool(d["chosen"] and d["chosen"] not in good)),
        spend=credit - d["remaining"],
        questions=len(d["steps"]),
        moved=int(any(s.get("retracted") for s in d["steps"])),
    )


def analyze():
    data = archive()
    grades = checked(data)
    budgets = [{k: Counter() for k in POLICIES} for credit in range(7)]
    orders = {}
    trace = {}
    for item, (domain, mode, spec) in zip(data["items"], schedule(), strict=True):
        name = domain.name
        task = domain.task(mode)
        source = domain.lookup(mode)
        slate = [Forecast(**f) for f in item["slate"]]
        good = {k for k, v in grades[name].items() if v["configs"][mode]["ok"]}
        trace[f"{name}-{mode}"] = []
        for credit, batch in enumerate(budgets):
            picks = {}
            for arm in POLICIES:
                d, w = run(task, slate, source, arm, credit, good)
                if credit == BUDGET:
                    check(
                        digest(d) == digest(item["paths"][arm]["decision"]), "counterfactual drift"
                    )
                batch[arm].update(w)
                picks[arm] = dict(
                    choice=d["chosen"],
                    questions=[s["plan"]["index"] for s in d["steps"]],
                    ok=w["ok"],
                )
            trace[f"{name}-{mode}"].append(picks)
        if not mode:
            orders[name] = [
                dict(order=seq, results=dict.fromkeys(POLICIES, 0))
                for seq in permutations(range(len(slate)))
            ]
        for row in orders[name]:
            current = [slate[i] for i in row["order"]]
            for arm in POLICIES:
                _, w = run(task, current, source, arm, BUDGET, good)
                row["results"][arm] += w["ok"]
    effects = {}
    for name, order in orders.items():
        check(len(order) == factorial(len(order[0]["order"])), "incomplete order test")
        effects[name] = {}
        for k in POLICIES:
            a = [v["results"]["decision"] - v["results"][k] for v in order]
            effects[name][k] = dict(
                lo=min(a),
                hi=max(a),
                mean=sum(a) / len(a),
                wins=sum(x > 0 for x in a),
                losses=sum(x < 0 for x in a),
            )
    by_arm = {
        k: {f: sum(e[k][f] for e in effects.values()) for f in ("lo", "hi", "mean")}
        for k in POLICIES
    }
    return dict(credits=budgets, order=orders, effect_by_task=effects, effect=by_arm, trace=trace)


if __name__ == "__main__":
    p = ArgumentParser()
    p.add_argument("--create", action="store_true")
    data = analyze()
    publish(PATH, data, p.parse_args().create)
    print(encode(data["effect"]))
    for credit, g in enumerate(data["credits"]):
        print(credit, {k: (v["ok"], v["wrong"], v["held"]) for k, v in g.items()})
