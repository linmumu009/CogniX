"""Post-outcome transfer to actual stage ten deliveries, under expanded authorization."""
from __future__ import annotations
from argparse import ArgumentParser
from collections import Counter
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory

from checks.engineering.ledger import check
from checks.tenth.calibrate import public_domain
from checks.tenth.smoke import edits
from checks.tenth.sources import tree
from checks.tenth_review.callers import TASKS, additions
from checks.tenth_review.boundary_review import portfolio
from checks.tenth_review.account import publish
from checks.tenth_review.grading import grades
from checks.tenth_review.second_review import RESULT
from deliberation.choice import POLICIES, Offer
from deliberation.loop import Task, Forecast, investigate
from discovery.record import digest, encode, load
from engineering.workspace import revision
from integrated_agent.controller import Session, Policy
from integrated_agent.storage import Copy
from integrated_agent.runtime import Runtime
from .audit import HERE

PATH = HERE / "transfer.json"


def fixture(h):
    targeted, _, ticket = additions(h)
    surface = ticket.surface
    avoid = {encode(r["input"]) for r in ticket.tests}
    custom = sorted(targeted, key=digest)
    ordinary = sorted(
        [x for x in public_domain(h) if surface.compatible(x) and encode(x) not in avoid],
        key=digest,
    )
    menu = sorted(custom[:2] + ordinary[:10], key=digest)
    other = custom[2:] + ordinary[10:20]
    check(
        len(menu) == 12
        and len(other) == 14
        and len(set(map(encode, menu + other))) == 26
        and all(surface.compatible(x) for x in menu + other),
        "invalid transfer scope",
    )
    return ticket, menu, other


def handoff(rt, ticket, base, selected, evidence):
    strong = replace(ticket, examples=ticket.examples + evidence)
    with TemporaryDirectory(prefix="transfer-") as tmp:
        copy = Copy(Path(tmp), base)
        agent = Session(copy, strong, rt, None, "historical", 0, policy=Policy(review="off"))
        result = agent.invoke({"op": "apply", "edits": edits(base, selected)})
        check(copy.finish() == revision(selected), "different historical program")
        return dict(
            status=result["status"],
            submitted=agent.space.ready,
            version=revision(selected),
            binding=strong.binding(),
            events=agent.space.reviewer.events,
        )


def trial(h, rt, programs, original_grades):
    ticket, menu, other = fixture(h)
    t = ticket.surface
    before = tree(h)
    base = rt.compile(before, t.entries)
    public = tuple(ticket.legacy + ticket.examples)
    known = [r["input"] for r in public]
    job = Task(ticket.text, public, tuple(Offer(x) for x in menu), revision(before))
    compiled = {k: rt.compile(f, t.entries) for k, f in programs.items()}

    def read(key, points):
        return rt.run(compiled[key], t.programs(points))

    def lookup(x):
        check((x in menu or x == known[0]) and t.compatible(x), "not an authorized comparison")
        (cell,) = rt.run(base, t.programs([x]))
        check("value" in cell, "uncertain legacy result")
        return job.source, cell["value"]["result"]

    slate = {}
    for k in programs:
        cells = read(k, known + menu)
        slate[k] = Forecast(k, tuple(cells[: len(known)]), tuple(cells[len(known) :]))
    paths = []
    for first in programs:
        choices = [first] + sorted(k for k in programs if k != first)[:3]
        for group, keys in (("single", [first]), ("pool", choices)):
            for arm in POLICIES:
                decision = investigate(job, [slate[k] for k in keys], arm, 3, lookup, read)
                check(decision["initial"] == list(range(len(keys))), "changed public acceptance")
                key = decision["chosen"]
                receipt = None
                if arm == "decision" and key:
                    receipt = handoff(rt, ticket, before, programs[key], decision["evidence"])
                    check(receipt["submitted"], "handoff failed after selection")
                paths.append(
                    dict(arm=arm, group=group, options=keys, decision=decision, receipt=receipt)
                )
    old = rt.run(base, t.programs(menu + other))
    check(all("value" in y for y in old), "invalid historical observation")
    reference = rt.run(rt.compile(tree(h, True), t.entries), t.programs(menu + other))
    check(encode(reference) == encode(old), "new compatibility requirement is inconsistent")
    results = {}
    for k in programs:
        actual = read(k, menu + other)
        bad = [
            i for i, (a, b) in enumerate(zip(actual, old, strict=True)) if encode(a) != encode(b)
        ]
        results[k] = dict(
            diff=bad,
            original=original_grades[k],
            ok=not bad and original_grades[k],
            expected=digest(old),
            observed=digest(actual),
        )
    return dict(menu=menu, checkpoints=other, grades=results, paths=paths)


def summary(table):
    out = {}
    for group in ("single", "pool"):
        for arm in POLICIES:
            counter = Counter()
            for result in table.values():
                for p in result["paths"]:
                    if (group, arm) != (p["group"], p["arm"]):
                        continue
                    d = p["decision"]
                    first = p["options"][0]
                    prev = result["grades"][first]["ok"]
                    chosen = d["chosen"]
                    ok = bool(chosen and result["grades"][chosen]["ok"])
                    counter.update(
                        n=1,
                        initial=prev,
                        withdrawn=first not in [p["options"][i] for i in d["live"]],
                        ok=ok,
                        rescued=ok and not prev,
                        lost=prev and not ok,
                        held=chosen is None,
                        escaped=chosen is not None and not ok,
                        questions=len(d["steps"]),
                    )
            out[group + "_" + arm] = dict(counter)
    return out


def main(create):
    rt = Runtime()
    programs, sources = portfolio()
    independent = grades()
    second = load(RESULT)["items"]
    table = {}
    for h in TASKS:
        batch = {k: f for k, (j, f) in sorted(programs.items()) if j == h}
        ratings = {}
        for k in batch:
            if k in independent:
                ratings[k] = independent[k]["ok"]
            else:
                matches = [
                    second[x["key"]]["ok"]
                    for x in sources
                    if x["copy"] == k and x["group"] == "second"
                ]
                check(len(set(matches)) == 1, "absent historical grade")
                ratings[k] = matches[0]
        table[h] = trial(h, rt, batch, ratings)
        print(h, len(batch), flush=True)
    counts = summary(table)
    publish(PATH, dict(table=table, summary=counts), create)
    print(encode(counts))


if __name__ == "__main__":
    p = ArgumentParser()
    p.add_argument("--create", action="store_true")
    main(p.parse_args().create)
