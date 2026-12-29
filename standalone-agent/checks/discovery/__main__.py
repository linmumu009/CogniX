"""Verify by default. The two commands that need desktop access require --cognix."""

from __future__ import annotations

import argparse
import json

from discovery.record import Data, digest, encode, load
from ..concepts.oracle import require
from . import blind, release, worlds
from .performance import Tape, assess


def example(tag: str, family: str, demo: bool) -> None:
    plan = release.validate()
    spec = plan["rounds"][tag]
    course = next(t for t in worlds.courses(spec["seed"], spec["side"]) if t["family"] == family)
    if not demo:
        print(encode(course["waves"][0]))
        return
    summary = load(release.SUMMARY)
    require(summary["protocol"] == digest(plan), "wrong protocol")
    group = summary["rounds"][tag]

    def records(name: str) -> list[Data]:
        rows = release.read_rows(tag, name)
        require(digest(rows) == group["digests"][name], "different archive")
        return rows

    saved = records("trials")
    i = next(i for i, r in enumerate(saved) if r["family"] == family)
    start = sum(r["calls"] for r in saved[:i])
    tape = Tape(saved=records("responses")[start : start + saved[i]["calls"]])
    r, agent = assess(course, tape)
    tape.report()
    require(all(r[k] == saved[i][k] for k in r), "changed example")
    audit = records("audit")
    case = next(
        row
        for row in audit
        if row["high"]["drift"]["value"]["early"] and not row["low"]["drift"]["value"]["first"]
    )
    decisions = {cost: case[cost]["drift"]["value"] for cost in ("low", "high")}
    print(
        json.dumps(
            {
                "round": tag,
                "family": family,
                "proposals": [v["result"] for v in tape.entries],
                "outcome": r["runs"][0],
                "transfer": r["transfer"],
                "cost": r["cost"],
                "without_model": r["local_cost"],
                "routed": group["routing"]["rows"][i],
                "paired_doubt_example": decisions,
                "agent": agent.version,
            },
            indent=2,
            ensure_ascii=False,
        )
    )


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "mode",
        nargs="?",
        default="verify",
        choices=["verify", "seal", "publish", "demo", "example", "blind"],
    )
    p.add_argument("--cognix", action="store_true")
    p.add_argument("--max-calls", type=int, default=0)
    p.add_argument("--round", choices=release.ROUNDS, default="A")
    p.add_argument("--family", choices=worlds.RELATIONS + worlds.LOCAL, default="neighbors")
    a = p.parse_args()
    if a.cognix != (a.mode in ("seal", "publish")):
        p.error("--cognix is required only for seal and publish")
    if a.mode == "publish":
        if not 1 <= a.max_calls <= release.CAP:
            p.error(f"provide --max-calls 1..{release.CAP} for this run")
    elif a.max_calls:
        p.error("--max-calls only applies to publish")
    if a.mode == "seal":
        release.seal()
    elif a.mode in ("demo", "example"):
        example(a.round, a.family, a.mode == "demo")
    elif a.mode == "blind":
        print(json.dumps(blind.run(), indent=2))
    else:
        r = release.run(online=a.mode == "publish", allowance=a.max_calls)
        if not r["ready"]:
            print("Failed:", [k for k, v in r["gates"].items() if not v])
            raise SystemExit(1)


if __name__ == "__main__":
    main()
