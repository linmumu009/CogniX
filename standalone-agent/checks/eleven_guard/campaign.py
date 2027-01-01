"""Freeze complete policies before scoring the crossed deployments."""
from __future__ import annotations
from pathlib import Path
from tempfile import TemporaryDirectory

from challenge_agent.agent import follow
from checks.eleven.campaign import archive, schedule
from checks.eleven.services import reference
from checks.eleven_extra import campaign as prior
from checks.eleven_extra.fresh import fresh
from checks.engineering.ledger import check, text_hash
from discovery.record import digest, load, save, encode
from integrated_agent.runtime import Runtime
from review_choice import review, RULES
from .cross import switches, condition, deployments, cross

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SEAL = HERE / "seal.json"
RESULT = HERE / "actions.json"


def contract():
    prior.check_seal()
    files = [
        *HERE.glob("*.py"),
        HERE / "PLAN.md",
        ROOT / "review_choice.py",
        ROOT / "tests/test_eleven_guard.py",
    ]
    paired = {}
    for d, m in deployments():
        task, *_ = condition(d, m)
        full = d.public + d.menu + d.holdout + tuple(fresh(d))
        check(
            all(encode(switches(d.name, x, m, m)) == encode(reference(d.name, m, x)) for x in full),
            "mismatched diagonal",
        )
        paired[f"{d.name}-{m}"] = digest([task.binding(), [cross(d.name, m, x) for x in full]])
    return dict(
        previous=digest(load(prior.RESULT)),
        rules=list(RULES),
        settings=paired,
        files={p.relative_to(ROOT).as_posix(): text_hash(p) for p in sorted(files)},
    )


def frozen():
    check(load(SEAL) == contract(), "changed guard protocol")


def tasks(data):
    by_id = {(r["spec"]["name"], r["spec"]["mode"]): r for r in data["items"]}
    historical = iter(load(prior.RESULT))
    for crossed in (False, True):
        fixtures = deployments() if crossed else ((d, m) for d, m, _ in schedule())
        for d, m in fixtures:
            task, lookup, grant = (
                condition(d, m) if crossed else (d.task(m), d.lookup(m), prior.grant(d, m))
            )
            all_bodies, slate = prior.sources(data, by_id[d.name, m])
            for missing in (None, *range(len(all_bodies))):
                keep = [i for i in range(len(slate)) if i != missing]
                header = dict(crossed=crossed, name=d.name, mode=m, drop=missing)
                start = None if crossed else next(historical)
                if start:
                    check(
                        all(start[k] == header[k] for k in ("name", "mode", "drop")),
                        "unmatched starting point",
                    )
                yield header, d, task, lookup, grant, [all_bodies[i] for i in keep], [
                    slate[i] for i in keep
                ], start
    check(next(historical, None) is None, "missing deployment")


def execute(create):
    frozen()
    if create:
        check(not RESULT.exists(), "already locked")
    rt = Runtime()
    rows = []
    for header, d, task, lookup, grant, bodies, slate, start in tasks(archive()):
        log = []

        def emit(kind, record):
            log.append([kind, digest(record)])

        row = dict(header, checks={}, log=log)
        if not start:
            with TemporaryDirectory(prefix="second-") as tmp:
                start = follow(
                    task,
                    bodies,
                    slate,
                    lookup,
                    Path(tmp),
                    runtime=rt,
                    budget=3,
                    extension=grant,
                    emit=emit,
                )
            row["preview"] = start
        row["prefix"] = digest(start)
        for rule in RULES:
            with TemporaryDirectory(prefix="confirm-") as tmp:
                row["checks"][rule] = review(
                    task, bodies, start, rule, lookup, Path(tmp), runtime=rt, emit=emit
                )
            check(start["spent"] + row["checks"][rule]["cost"] <= 3, "excess cost")
        rows.append(row)
        if len(rows) % 10 == 0:
            print(len(rows), d.name, flush=True)
    if create:
        save(RESULT, rows)
    else:
        check(digest(load(RESULT)) == digest(rows), "different final check")
    print("frozen review records", len(rows), digest(rows))
