"""Investigate surviving assumptions without reinstating withdrawn programs."""
from __future__ import annotations

from dataclasses import replace
from pathlib import Path

from deliberation.loop import Offer, investigate
from deliberation.work import Bench, module
from discovery.record import digest, encode
from engineering.workspace import revision
from .ideas import proposals, remaining_split, splice

PHASES = ("dispute", "residual", "expanded", "combined")


def follow(
    task, drafts, slate, lookup, folder: Path, *, runtime=None, budget=3, extension=None, emit=None
):
    """One fresh deployment and one immutable proposal set per call.

    extension, when provided, is (field, prefix, permits, lookup). Never give a newly
    generated input to the ordinary reference method. All writes go through A.
    """
    bench = Bench(task, runtime)
    programs = {revision(module(b)): b for b in drafts}
    if list(programs) != [f.version for f in slate]:
        raise ValueError("forecasts belong to another set")
    original = list(programs.values())
    bench.versions = {k: module(b) for k, b in programs.items()}
    first = investigate(task, slate, "dispute", budget, lookup, bench.read, emit)
    answers = list(first["evidence"])
    asked = [s["plan"]["index"] for s in first["steps"]]
    live = list(first["live"])
    balance = first["remaining"]
    held = first["held"]
    events = []
    additions = []
    extra_cells = 0
    choices = {"dispute": first["chosen"]}
    if emit:
        emit("scope", {"task": task.binding(), "forecasts": first["forecasts"]})

    def lead():
        return slate[live[0]].version if live and not held else None

    def test(offer, rows, reader, info):
        nonlocal balance, live, held
        if offer.cost > balance or info["cost"] != offer.cost:
            raise ValueError("unauthorized overrun")
        brief = replace(task, offers=(offer,))
        if emit:
            emit("intent", info)
        attempt = investigate(brief, rows, "coverage", offer.cost, reader, bench.read, emit)
        if attempt["remaining"] != 0:
            raise ValueError("missing observation")
        answers.extend(attempt["evidence"])
        balance -= offer.cost
        held = attempt["held"]
        live = [live[i] for i in attempt["live"]]
        events.append(dict(intent=info, check=attempt))

    while lead() and balance:
        q = remaining_split(slate, first["initial"], asked, task.offers, balance)
        if q is None:
            break
        k = q["index"]
        offer = task.offers[k]
        only = [replace(slate[i], cells=(slate[i].cells[k],)) for i in live]
        test(offer, only, lookup, dict(kind="residual", cost=offer.cost, **q))
        asked.append(k)
    choices["residual"] = lead()

    if extension and lead() and len(live) > 1 and balance >= 2 and len(task.offers) < 64:
        field, prefix, permits, extra_read = extension
        previously = {encode(o.point) for o in task.offers} | {
            encode(x["input"]) for x in task.public
        }
        points = [
            x
            for x in proposals(task.public, [original[i] for i in live], field, prefix, permits)
            if encode(x) not in previously
        ]
        prices = tuple(Offer(x, 2) for x in points)
        if points:
            projected = [
                replace(slate[i], cells=tuple(bench.read(slate[i].version, points))) for i in live
            ]
            extra_cells = len(points) * len(live)
            choice = remaining_split(projected, range(len(projected)), [], prices, balance)
            if choice:
                k = choice["index"]
                only = [replace(f, cells=(f.cells[k],)) for f in projected]

                def authorized(x):
                    if encode(x) != encode(task.public[0]["input"]) and not permits(x):
                        raise ValueError("permission expired")
                    return extra_read(x)

                test(
                    prices[k],
                    only,
                    authorized,
                    dict(
                        kind="expanded",
                        cost=2,
                        menu=points,
                        predictions=digest([f.cells for f in projected]),
                        **choice,
                    ),
                )
                additions.append(prices[k])
    choices["expanded"] = lead()

    # A new contract binds even the generated inputs. No pass from the
    # earlier evidence set is used as a final acceptance receipt.
    expanded = replace(task, offers=task.offers + tuple(additions))
    final = Bench(expanded, bench.rt)
    final.versions = bench.versions.copy()
    selected = lead()
    attempts = []
    if not selected and not held and answers:
        for body, idea in splice(original):
            key, checks = final.choose_repair([body], answers, programs.keys())
            attempts.append(dict(idea=idea, body=body, checks=checks))
            if key:
                selected = key
                break
    choices["combined"] = selected
    delivery = final.deliver(folder, selected, answers) if selected else None
    return dict(
        choices=choices,
        spent=budget - balance,
        held=held,
        initial=first,
        events=events,
        extra_cells=extra_cells,
        attempts=attempts,
        delivery=delivery,
        acquired=answers,
        scope=expanded.binding(),
    )
