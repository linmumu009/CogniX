"""Frozen input generation, post-outcome. No live proposal interface."""
from __future__ import annotations
from pathlib import Path
from tempfile import TemporaryDirectory
import string
from discovery.record import digest, encode, load, save
from engineering.workspace import revision
from integrated_agent.runtime import Runtime
from checks.eleven.campaign import archive, schedule
from checks.eleven.services import domains, reference
from checks.engineering.ledger import check, text_hash
from deliberation.loop import Forecast
from deliberation.work import bodies, module
from challenge_agent.agent import follow
from .fresh import hashes

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SEAL = HERE / "seal.json"
RESULT = HERE / "paths.json"


def protocol():
    paths = list((ROOT / "challenge_agent").glob("*.py")) + list(HERE.glob("*.py"))
    paths.extend((HERE / "PLAN.md", ROOT / "tests/test_eleven_extra.py"))
    return dict(
        source=digest(archive()),
        new_cases={d.name: hashes(d) for d in domains()},
        files={p.relative_to(ROOT).as_posix(): text_hash(p) for p in sorted(paths)},
    )


def check_seal():
    check(load(SEAL) == protocol(), "changed supplemental plan")


def grant(d, mode):
    if d.name in ("decimal", "bisect"):
        return None
    allowed = set()
    task = d.task(mode)
    for row in task.public:
        x = row["input"]
        for pos in (0, len(x["s"]) // 2):
            for c in string.punctuation:
                y = dict(x, s="K11" + x["s"][:pos] + c + x["s"][pos:])
                allowed.add(encode(y))

    def permits(x):
        return encode(x) in allowed

    def read(x):
        check(permits(x) or encode(x) == encode(task.public[0]["input"]), "unapproved extension")
        return task.source, reference(d.name, mode, x)

    return "s", "K11", permits, read


def sources(data, row):
    drafts = bodies(data["calls"][row["spec"]["name"] + "-initial"]["reply"])
    bykey = {revision(module(b)): b for b in drafts}
    check(list(bykey) == [f["version"] for f in row["slate"]], "version sequence changed")
    return list(bykey.values()), [Forecast(**f) for f in row["slate"]]


def run(create):
    check_seal()
    if create:
        check(not RESULT.exists(), "already done")
    data = archive()
    rt = Runtime()
    output = []
    for row, (d, mode, spec) in zip(data["items"], schedule(), strict=True):
        drafts, slate = sources(data, row)
        for drop in [None, *range(len(drafts))]:
            eligible = [i for i in range(len(slate)) if i != drop]
            log = []

            def emit(kind, record):
                log.append([kind, digest(record)])

            with TemporaryDirectory(prefix="residual-") as tmp:
                result = follow(
                    d.task(mode),
                    [drafts[i] for i in eligible],
                    [slate[i] for i in eligible],
                    d.lookup(mode),
                    Path(tmp),
                    runtime=rt,
                    extension=grant(d, mode),
                    emit=emit,
                )
            if drop is None:
                check(
                    digest(result["initial"]) == digest(row["paths"]["dispute"]["decision"]),
                    "did not reproduce original prefix",
                )
            check(result["spent"] <= 3, "price changed")
            output.append(
                dict(
                    name=d.name,
                    mode=mode,
                    drop=drop,
                    log=log,
                    slate=[slate[i].version for i in eligible],
                    **result,
                )
            )
        print(d.name, mode, len(output), flush=True)
    if create:
        save(RESULT, output)
    else:
        check(digest(load(RESULT)) == digest(output), "different supplemental decisions")
    print("paths", len(output), digest(output))
