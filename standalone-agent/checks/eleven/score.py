"""Post-lock evaluation on every proposed program. Never imported by the controller."""
from __future__ import annotations

from discovery.record import digest, encode, save, load
from integrated_agent.runtime import Runtime, probe, Invalid
from engineering.workspace import revision
from deliberation.work import bodies, module, ENTRY, API
from deliberation.loop import observed
from checks.engineering.ledger import check
from checks.engineering_v8 import browser
from checks.green_review.engines import same_cell
from .services import domains, reference
from .campaign import archive, HERE

GRADES = HERE / "grades.json"


def assess(rt, v8, d, files):
    points = d.public + d.menu + d.holdout
    programs = [probe(API, x) for x in points]
    try:
        compiled = rt.compile(files, [ENTRY])
    except Invalid:
        return dict(invalid=True, configs=[{"ok": False}, {"ok": False}])
    quick = rt.run(compiled, programs)
    check(len(quick) == 31, "incomplete evaluation")
    configs = []
    for mode in (0, 1):
        expected = [observed(reference(d.name, mode, x)) for x in points]
        flags = v8(
            compiled,
            {
                str(i): same_cell(body, y)
                for i, (body, y) in enumerate(zip(programs, expected, strict=True))
            },
        )
        bad = [
            i
            for i, (l, r) in enumerate(zip(quick, expected, strict=True))
            if encode(l) != encode(r)
        ]
        chrome = [i for i in range(len(points)) if flags[str(i)] != "pass"]
        all_bad = sorted(set(bad + chrome))
        configs.append(
            dict(
                ok=not all_bad,
                quick=bad,
                v8=chrome,
                expected=digest(expected),
                status={str(i): flags[str(i)] for i in chrome},
            )
        )
    return dict(invalid=False, configs=configs, cells=quick)


def score(create=False):
    data = archive()
    if create:
        check(not GRADES.exists(), "scores are already frozen")
    rt = Runtime()
    table = {}
    with browser() as (version, v8):
        for d in domains():
            candidates = {}
            for key, c in data["calls"].items():
                if key.startswith(d.name + "-"):
                    for body in bodies(c["reply"]):
                        files = module(body)
                        candidates[revision(files)] = files
            table[d.name] = {k: assess(rt, v8, d, f) for k, f in candidates.items()}
            print(d.name, len(candidates), flush=True)
    result = dict(archive=digest(data), table=table)
    if create:
        save(GRADES, dict(result, chrome=version))
    else:
        old = load(GRADES)
        old.pop("chrome")
        check(digest(old) == digest(result), "different held-out assessment")
    print("evaluated", sum(map(len, table.values())), version, digest(result))
