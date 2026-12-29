"""Rerun a recorded proposal on real XML copies, then change the writer without warning."""

from __future__ import annotations

from pathlib import Path
from random import Random
from tempfile import TemporaryDirectory
from xml.etree import ElementTree

from discovery.agent import Agent
from discovery.operate import operate
from discovery.record import Data, digest
from ..concepts.oracle import require
from .oracle import checked, compact
from .performance import Tape, outside
from .worlds import courses, project


def read(path: Path, word: str, symbol: str, flip: int, changed: bool) -> int:
    body = "".join("-" if c == symbol else "a" for c in word)
    lead = "-" if changed else "a"
    path.write_bytes(("<page><!-- " + lead + body + " --></page>").encode("ascii"))
    try:
        tree = ElementTree.parse(path)
        require(tree.getroot().tag == "page", "different file")
        error = 0
    except ElementTree.ParseError:
        error = 1
    return error ^ flip


def run(seed: int, side: int, records: list[Data], expected: Data) -> Data:
    course = next(courses(seed, side))
    require(course["family"] == expected["family"] == "neighbors", "wrong source")
    char, flip = course["symbol"], course["invert"]
    key = course["waves"][0]["work"]["present"]["criterion"]
    rng = Random(f"xml.{seed}")
    trigger = project(rng, key, funded=False, count=1)
    t = trigger["work"]["present"]
    # Guaranteed witness. There is no internal run, but all begin with the critical character.
    for r in t["items"]:
        r["x"] = ((char + str(1 - int(char))) * 9)[: len(r["x"])]
    jobs = [
        *course["waves"],
        trigger,
        project(rng, key, funded=True, calls=0, count=24),
        project(rng, key, funded=False, count=24),
    ]
    main = Agent()
    checker = Agent()
    tape = Tape(saved=records)
    control = Tape(saved=records)
    reads = 0
    history = []
    with TemporaryDirectory(prefix="discovery-xml-") as scratch:
        path = Path(scratch) / "export.xml"
        for i, brief in enumerate(jobs):

            def measure(kind: str, scope: str, item: str, x: str) -> int:
                nonlocal reads
                reads += 1
                return read(path, x, char, flip, i >= 3)

            def law(x: str) -> int:
                return int(char * 2 in x or (i >= 3 and x[0] == char)) ^ flip

            s = main.begin(brief)
            actual = operate(s, measure, tape)
            reference = checked(checker, brief, law, control)
            require(
                actual == reference, "physical result or history differs from independent grader"
            )
            history.append(compact(actual))
            if i < 3:
                require(history[-1] == expected["runs"][i], "proposal replay diverged")
            main.commit(s)
            main = Agent.load(main.export())
    require(
        tape.report() == control.report() and main.version == checker.version, "unmatched replay"
    )
    transfer = outside(history[4]["tested"], law)
    return {
        "law_changed_at": 145,
        "symbol": char,
        "invert": flip,
        "physical_reads": reads,
        "jobs": sum(1 + len(b["work"]["queue"]) for b in jobs),
        "replayed": tape.count,
        "detected": history[3]["retired"],
        "recovered": bool(
            transfer
            and not transfer["errors"]
            and history[3]["retired"]
            and not any(d["retired"] for d in history[4:])
        ),
        "transfer": transfer,
        "phases": history,
        "digest": digest(history),
    }
