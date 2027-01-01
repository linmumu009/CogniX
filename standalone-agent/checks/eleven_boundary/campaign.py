"""Predict only on the 128 new inquiry points before revealing any outcomes."""
from __future__ import annotations
from dataclasses import replace
from pathlib import Path

from checks.eleven.campaign import archive, schedule
from checks.eleven.services import domains, reference
from checks.eleven_extra import campaign as extra
from checks.engineering.ledger import check, text_hash
from deliberation.work import Bench, module
from discovery.record import digest, load, save
from engineering.workspace import revision
from integrated_agent.runtime import Runtime

from .inputs import panel
from .selection import choose

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SEAL = HERE / "seal.json"
PICKS = HERE / "choices.json"
ARMS = ("decision", "combined")


def contract():
    extra.check_seal()
    groups = {}
    for d in domains():
        xs = panel(d)
        groups[d.name] = dict(
            ask=digest(xs[:128]),
            reserved=digest(xs[128:]),
            expected=[digest([reference(d.name, m, x) for x in xs]) for m in (0, 1)],
        )
    files = [*HERE.glob("*.py"), HERE / "PLAN.md", ROOT / "tests/test_eleven_boundary.py"]
    return dict(
        previous=digest(load(extra.RESULT)),
        groups=groups,
        files={p.relative_to(ROOT).as_posix(): text_hash(p) for p in sorted(files)},
    )


def frozen():
    check(load(SEAL) == contract(), "boundary contract changed")


def fixtures():
    data = archive()
    previous = {(r["name"], r["mode"]): r for r in load(extra.RESULT) if r["drop"] is None}
    for row, (d, m, _) in zip(data["items"], schedule(), strict=True):
        if m == 0:
            drafts, slate = extra.sources(data, row)
            files = {revision(module(b)): module(b) for b in drafts}
            programs = [x.version for x in slate]
            related = {}
        main = row["paths"]["decision"]
        later = previous[d.name, m]
        for a in later["attempts"]:
            version = module(a["body"])
            files[revision(version)] = version
        check(
            main["delivery"]["submitted"] and later["delivery"]["submitted"], "invalid comparison"
        )
        related[f"decision-{m}"] = dict(
            version=main["version"], evidence=main["decision"]["evidence"]
        )
        related[f"combined-{m}"] = dict(
            version=later["choices"]["combined"], evidence=later["acquired"]
        )
        if m == 1:
            yield d, files, programs, related


def picks(d, xs, programs, related, cells):
    plans = {}
    for name, choice in related.items():
        task = d.task(int(name[-1]))
        history = [*task.public, *choice["evidence"]]
        key = choice["version"]
        blocks = []
        for start in range(0, 128, 16):
            block = slice(start, start + 16)
            selected = choose(
                xs[block], history, cells[key][block], [cells[k][block] for k in programs]
            )
            blocks.append({rule: start + k for rule, k in selected.items()})
        plans[name] = dict(selection=blocks, version=key, history=digest(history))
    return dict(cells=cells, plans=plans)


def run(create):
    frozen()
    check(not create or not PICKS.exists(), "already selected")
    choices = {}
    rt = Runtime()
    for d, files, programs, related in fixtures():
        xs = panel(d)[:128]
        # A different deployment never provides observations for a forecast.
        # Only the isolated JS and these unlabelled inputs are executed.
        bench = Bench(replace(d.task(0), offers=()), rt)
        bench.versions = files
        cells = {k: bench.read(k, xs) for k in files}
        choices[d.name] = picks(d, xs, programs, related, cells)
        print(d.name, len(files), flush=True)
    if create:
        save(PICKS, choices)
    else:
        check(choices == load(PICKS), "changed inquiry")
    print("choices", digest(choices))
