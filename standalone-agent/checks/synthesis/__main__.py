"""An amended agent, the same original gates, plus prospective new relationships."""

from __future__ import annotations

import argparse
from hashlib import sha256
from pathlib import Path
import secrets

from discovery.record import Data, digest, encode, load
from ..concepts.oracle import require
from ..discovery import release
from ..discovery.performance import Tape
from . import novel, replay

HERE = Path(__file__).resolve().parent
ROOT = release.ROOT
SEAL = HERE / "sealed.json"
REPORT = HERE / "summary.json"
FIRST = "22e66bbd66abad28d03dbedfb56e586b28d1f0bd98761dcf871a24cbcc6dbb4a"
LIMIT = 16
ROUNDS = ("C", "D")


def sources() -> dict[str, str]:
    paths = [
        HERE / "PROTOCOL.md",
        ROOT / "adaptive_study.py",
        ROOT / "tests/test_synthesis.py",
        ROOT / "checks/discovery/erratum.json",
        ROOT / "checks/discovery/summary.json",
        ROOT / "checks/discovery/sealed.json",
    ]
    for folder in ("synthesis", "checks/synthesis", "checks/transfer_review"):
        paths.extend((ROOT / folder).glob("*.py"))
    paths.extend((ROOT / "checks/discovery").glob("round-*.jsonl"))
    return {
        p.relative_to(ROOT).as_posix(): sha256(p.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
        for p in sorted(paths)
    }


def materials(seed: int, side: int) -> Data:
    return {"seed": seed, "side": side, "cases": digest(list(novel.courses(seed, side)))}


def register() -> None:
    require(not SEAL.exists() and not REPORT.exists(), "already registered")
    old = release.validate()
    seeds = secrets.SystemRandom().sample(range(2**31, 2**32), 2)
    record = {
        "parent": FIRST,
        "limit": LIMIT,
        "route": old["route"],
        "sources": sources(),
        "trials": {r: materials(seeds[i], i) for i, r in enumerate(ROUNDS)},
    }
    release.put(SEAL, release.pretty(record), True)
    print("Sealed revision", digest(validate()))


def validate() -> Data:
    parent = release.validate()
    plan = load(SEAL)
    require(plan["parent"] == digest(load(release.SUMMARY)) == FIRST, "different original")
    require(
        plan["sources"] == sources()
        and plan["limit"] == LIMIT
        and plan["route"] == parent["route"],
        "source, terms or route changed",
    )
    trials = plan["trials"]
    require(
        tuple(trials) == ROUNDS and len({t["seed"] for t in trials.values()}) == len(ROUNDS),
        "missing trial",
    )
    for i, r in enumerate(ROUNDS):
        seed = trials[r]["seed"]
        require(2**31 <= seed < 2**32 and materials(seed, i) == trials[r], "changed cases")
    return plan


def gate(prior: Data, results: dict[str, Data]) -> Data:
    checks = {
        "all_original": all(prior["gates"].values()),
        "fresh_total": sum(s["exact"] for s in results.values()) >= 12,
        "real_model_gain": sum(s["novel"] for s in results.values()) >= 2,
        "fresh_savings": sum(s["cost"] for s in results.values())
        < sum(s["local_cost"] for s in results.values()),
    }
    for tag, s in results.items():
        checks.update(
            {
                tag + "_unseen": s["exact"] >= 5 and s["novel"] >= 1 and s["exact"] > s["offline"],
                tag + "_selective": s["foregone"] >= 1
                and 0 < s["calls"]["usable"] <= s["calls"]["calls"] <= LIMIT // 2,
                tag + "_projection": s["changed"] >= 1,
                tag + "_worth": s["cost"] < s["cheap"],
            }
        )
    return checks


def run(*, online: bool = False, cap: int = 0) -> Data:
    plan = validate()
    provider = None
    if online:
        from discovery.online import Ledger, connection

        require(
            not REPORT.exists() and connection() == plan["route"],
            "already complete or different route",
        )
        provider = Ledger(
            ROOT / "runs" / "synthesis-formal" / digest(plan),
            plan["route"]["route"],
            digest(plan),
            LIMIT,
            cap,
        )
    results: dict[str, Data] = {}
    for tag, material in plan["trials"].items():
        path = HERE / f"round-{tag}-responses.jsonl"
        saved = (
            None if online else [release.parse_json(s) for s in path.read_text("utf8").splitlines()]
        )
        tape = Tape(provider, saved)
        summary, rows = novel.run(material["seed"], material["side"], tape)
        results[tag] = {**summary, "detail": digest(rows)}
        release.put(path, "".join(encode(t) + "\n" for t in tape.entries), online)
        release.put(
            HERE / f"round-{tag}-trials.jsonl", "".join(encode(t) + "\n" for t in rows), online
        )
        print(
            tag,
            "exact",
            summary["exact"],
            "local",
            summary["offline"],
            "calls",
            tape.count,
            flush=True,
        )
    if provider:
        require(
            sum(r["calls"]["calls"] for r in results.values()) == len(provider.index),
            "missed billing",
        )
        print("New", provider.sent, "reused", provider.reused, flush=True)
    prior, details = replay.run()
    for tag, evidence in details.items():
        release.put(HERE / f"round-{tag}-replay.json", encode(evidence) + "\n", online)
    checks = gate(prior, results)
    report = {
        "registration": digest(plan),
        "replay": prior,
        "trials": results,
        "gates": checks,
        "ready": all(checks.values()),
    }
    release.put(REPORT, release.pretty(report), online)
    print(
        "Published" if online else "Verified",
        "revision",
        digest(report),
        "ready",
        report["ready"],
        flush=True,
    )
    return report


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("mode", choices=("seal", "publish", "verify"), default="verify", nargs="?")
    p.add_argument("--cognix", action="store_true")
    p.add_argument("--max-calls", type=int, default=0)
    a = p.parse_args()
    if a.mode == "publish":
        if not a.cognix or not 1 <= a.max_calls <= LIMIT:
            p.error(f"explicit --cognix --max-calls 1..{LIMIT} required")
    elif a.cognix or a.max_calls:
        p.error("offline mode")
    if a.mode == "seal":
        register()
        return
    result = run(online=a.cognix, cap=a.max_calls)
    if not result["ready"]:
        print("Failed", [k for k, v in result["gates"].items() if not v])
        raise SystemExit(1)


if __name__ == "__main__":
    main()
