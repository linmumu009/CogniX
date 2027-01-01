"""Apply the existing A-based session to alternative, authorized proposal sources."""
from __future__ import annotations
from pathlib import Path
from tempfile import TemporaryDirectory

from checks.eleven.campaign import archive
from checks.eleven.services import reference
from checks.eleven_extra import campaign as extra
from checks.eleven_guard import campaign as guard
from checks.eleven_guard.cross import switches, condition
from checks.eleven_boundary import campaign as wider
from checks.engineering.ledger import text_hash, check
from discovery.record import load, save, digest, encode
from deliberation.choice import Offer
from deliberation.loop import Task, eligible
from deliberation.session import Session
from deliberation.work import Bench, module, bodies
from engineering.workspace import revision
from integrated_agent.runtime import Runtime

from .panels import domain, original, more
from .standard import TABLE, implementations, HERE

ROOT = HERE.parents[1]
SEAL = HERE / "seal.json"
FILE = HERE / "paths.json"
SETTINGS = ("00", "11", "01", "10")


def proposals():
    data = archive()
    record = next(r for r in data["items"] if r["spec"]["name"] == "fold")
    return extra.sources(data, record)[0], list(implementations())


def setups():
    d = domain()
    old = {(r["mode"]): r for r in load(extra.RESULT) if r["name"] == "fold" and r["drop"] is None}
    crossed = {
        r["mode"]: r["preview"]
        for r in load(guard.RESULT)
        if r["crossed"] and r["name"] == "fold" and r["drop"] is None
    }
    for key in SETTINGS:
        m = int(key[0])
        if key[0] == key[1]:
            base = d.task(m)
            record = old[m]
        else:
            base = condition(d, m)[0]
            record = crossed[m]
        chosen = record["choices"]["combined"]
        check(
            record["delivery"]["submitted"] and record["delivery"]["version"] == chosen,
            "no eligible starting point",
        )
        yield key, base, chosen, record["acquired"]


def contract():
    wider.frozen()
    guard.frozen()
    paths = [
        *HERE.glob("*.py"),
        HERE / "PLAN.md",
        HERE / "LICENSE.txt",
        TABLE,
        ROOT / "tests/test_eleven_witness.py",
    ]
    before = {key: digest([task.binding(), prior, seen]) for key, task, prior, seen in setups()}
    return dict(
        programs=digest(proposals()),
        before=before,
        old=digest(original()),
        menu=digest(more()[:256]),
        holdout=digest(more()[256:]),
        files={p.relative_to(ROOT).as_posix(): text_hash(p) for p in sorted(paths)},
    )


def frozen():
    check(load(SEAL) == contract(), "changed witness plan")


def lookup(key, task):
    a, b = map(int, key)
    valid = {encode(o.point) for o in task.offers} | {encode(task.public[0]["input"])}

    def read(point):
        check(encode(point) in valid, "unapproved read")
        value = switches("fold", point, a, b) if a != b else reference("fold", a, point)
        return task.source, value

    return read


def panels(task, evidence):
    for section, xs in [("seen", original()[47:175]), ("unseen", more()[:256])]:
        for start in range(0, len(xs), 16):
            yield section, start // 16, Task(
                task.text,
                task.public + tuple(evidence),
                tuple(Offer(p) for p in xs[start : start + 16]),
                task.source,
            )


def run_one(runtime, key, task, options, budget):
    reply = dict(plan=dict(op="propose", bodies=options))
    check(bodies(reply) == options, "proposal size")
    session = Session(task, reply, runtime=runtime)
    log = []

    def emit(k, v):
        log.append([k, digest(v)])

    with TemporaryDirectory(prefix="agreement-") as tmp:
        outcome = session.run("dispute", budget, lookup(key, task), Path(tmp), emit=emit)
    return dict(log=log, versions=[v.version for v in session.slate], path=outcome)


def execute(create):
    frozen()
    check(not create or not FILE.exists(), "witness actions already sealed")
    rt = Runtime()
    model, standard = proposals()
    all_bodies = {revision(module(b)): b for b in model + standard}
    groups = {}
    for key, task, prior, evidence in setups():
        cold = {
            source: run_one(rt, key, task, options, 3)
            for source, options in [("model", model), ("standard", standard)]
        }
        after = Task(task.text, task.public + tuple(evidence), (), task.source)
        bench = Bench(after, rt)
        challenge = bench.predict(standard)
        viable = [v.version for v in challenge if eligible(after, v) and v.version != prior]
        options = [all_bodies[k] for k in [prior, *viable[:3]]]
        trials = []
        for which, n, job in panels(task, evidence):
            trial = run_one(rt, key, job, options, 1)
            trials.append(dict(section=which, index=n, **trial))
        groups[key] = dict(start=prior, cold=cold, options=viable, trials=trials)
        print(key, len(trials), flush=True)
    if create:
        save(FILE, groups)
    else:
        check(digest(load(FILE)) == digest(groups), "different witness actions")
    print("matched", digest(groups))
