"""Test smaller questions over the unchanged desktop channel. Offline by default."""

from __future__ import annotations

import argparse
from hashlib import sha256
from pathlib import Path
import secrets

from discovery.agent import Agent
from discovery.record import Data, digest, encode, load
from relations.agent import work
from ..concepts.oracle import require
from ..discovery import release
from ..discovery.performance import Tape
from ..synthesis import __main__ as revision
from . import cases, score

HERE = Path(__file__).resolve().parent
ROOT = release.ROOT
SEAL = HERE / "sealed.json"
REPORT = HERE / "summary.json"
PARENT = "322a327c9ff2ea607a0a2e2d760d95fb5bb2c2497bb1088ca042046b80b941c9"
LIMIT = 8
ROUNDS = ("E", "F")


def sources() -> dict[str, str]:
    files = [HERE / "PROTOCOL.md", ROOT / "tests/test_relations.py", revision.SEAL, revision.REPORT]
    for p in (HERE, ROOT / "relations"):
        files.extend(p.glob("*.py"))
    files.extend(revision.HERE.glob("round-*"))
    return {
        p.relative_to(ROOT).as_posix(): sha256(p.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
        for p in sorted(files)
    }


def material(seed: int, side: int) -> Data:
    return {"seed": seed, "side": side, "cases": digest(list(cases.courses(seed, side)))}


def register() -> None:
    require(not SEAL.exists() and not REPORT.exists(), "already registered")
    parent = revision.validate()
    seeds = secrets.SystemRandom().sample(range(2**32, 2**33), 2)
    plan = {
        "parent": PARENT,
        "route": parent["route"],
        "limit": LIMIT,
        "sources": sources(),
        "trials": {t: material(seeds[i], i) for i, t in enumerate(ROUNDS)},
    }
    release.put(SEAL, release.pretty(plan), True)
    print("Registered", digest(validate()))


def validate() -> Data:
    parent = revision.validate()
    prior = load(revision.REPORT)
    plan = load(SEAL)
    require(
        plan["parent"] == digest(prior) == PARENT and prior["registration"] == digest(parent),
        "different revision",
    )
    require(
        plan["route"] == parent["route"]
        and plan["limit"] == LIMIT
        and plan["sources"] == sources(),
        "sources, connection or budget changed",
    )
    trials = plan["trials"]
    require(
        tuple(trials) == ROUNDS and len({m["seed"] for m in trials.values()}) == 2,
        "different rounds",
    )
    for i, t in enumerate(ROUNDS):
        seed = trials[t]["seed"]
        require(2**32 <= seed < 2**33 and trials[t] == material(seed, i), "different work")
    return plan


def gates(prior: Data, reused: Data, results: dict[str, Data]) -> Data:
    checks = revision.gate(prior, results)
    checks["old_repairs"] = (
        all(
            len(r["cases"]) == 9 and all(s["far"]["exact"] for s in r["cases"])
            for r in reused.values()
        )
        and tuple(reused) == revision.ROUNDS
    )
    checks["budget"] = sum(s["calls"]["calls"] for s in results.values()) <= LIMIT
    for t, r in results.items():
        c = r["linked_costs"]
        checks[t + "_complete"] = r["cases"] == 9 and r["jobs"] == 1296 and r["calls"]["calls"] <= 4
        checks[t + "_invention"] = r["composed"] >= 1
        checks[t + "_choice"] = r["active"] >= 1 and not r["stable_retired"] and r["recovered"] >= 1
        checks[t + "_linked_value"] = (
            c["changed_active"] + c["stable_active"] < c["changed_passive"] + c["stable_passive"]
        )
    return checks


def read(tag: str, key: str) -> list[Data]:
    return [
        release.parse_json(s)
        for s in (HERE / f"round-{tag}-{key}.jsonl").read_text("utf8").splitlines()
    ]


def run(*, online: bool = False, cap: int = 0) -> Data:
    plan = validate()
    parent = load(revision.REPORT)
    source = None
    if online:
        from discovery.online import Ledger, connection

        require(
            not REPORT.exists() and connection() == plan["route"],
            "finished or different connection",
        )
        source = Ledger(
            ROOT / "runs" / "relations-formal" / digest(plan),
            plan["route"]["route"],
            digest(plan),
            LIMIT,
            cap,
        )
    reused = {tag: score.prior(m) for tag, m in load(revision.SEAL)["trials"].items()}
    summary: dict[str, Data] = {}
    for tag, m in plan["trials"].items():
        tape = Tape(source, None if online else read(tag, "responses"))
        s, rows = score.measure(m["seed"], m["side"], tape)
        for key, entries in (("responses", tape.entries), ("trials", rows)):
            release.put(
                HERE / f"round-{tag}-{key}.jsonl",
                "".join(encode(t) + "\n" for t in entries),
                online,
            )
        summary[tag] = {**s, "detail": digest(rows)}
        print(
            tag,
            "exact",
            s["exact"],
            "increment",
            s["novel"],
            "recovered",
            s["recovered"],
            flush=True,
        )
    if source:
        require(
            sum(r["calls"]["calls"] for r in summary.values()) == len(source.index), "missing debit"
        )
        print("New", source.sent, "reused", source.reused, flush=True)
    tests = gates(parent["replay"], reused, summary)
    report = {
        "registration": digest(plan),
        "revisit": reused,
        "trials": summary,
        "gates": tests,
        "ready": all(tests.values()),
    }
    release.put(REPORT, release.pretty(report), online)
    print(
        "Published" if online else "Verified",
        "relations",
        digest(report),
        "ready",
        report["ready"],
        flush=True,
    )
    return report


def demo(tag: str, family: str | None) -> Data:
    plan = validate()
    report = load(REPORT)
    records, responses = read(tag, "trials"), read(tag, "responses")
    meta = report["trials"][tag]
    require(
        report["registration"] == digest(plan)
        and meta["detail"] == digest(records)
        and meta["calls"]["digest"] == digest(responses),
        "changed demonstration records",
    )
    m = plan["trials"][tag]
    start = 0
    for row, c in zip(records, cases.courses(m["seed"], m["side"]), strict=True):
        n = row["agent"]["billed"]
        if (family and family == row["family"]) or (not family and row["extra"]):
            require(row["material"] == digest(c), "wrong environment")
            tape = Tape(saved=responses[start : start + n])
            f = cases.truth(c["family"], m["side"])
            owner = Agent()
            sources = []
            cost = 0
            for brief, expected in zip(c["waves"], row["agent"]["waves"], strict=True):
                r = work(owner, brief, lambda phase, scope, item, x: f(x), provider=tape)
                d = r["decision"]
                require(d["tip"] == expected["tip"], "unexpected integration result")
                sources.extend(r["sources"])
                cost += d["net_cost"]
                owner = Agent.load(owner.export())
            require(
                cost == row["agent"]["cost"] and sources == row["agent"]["decisions"],
                "changed purchase",
            )
            link = row["link"]
            comparison = None
            if link:
                tested = sequence_for_demo(owner, link, c, f, m, row)
                comparison = {k: tested[k] for k in ("low", "high")}
            return {
                "family": c["family"],
                "cost": cost,
                "local": row["offline"]["cost"],
                "proposals": sources,
                "calls": tape.report(),
                "learned": row["agent"]["waves"][0]["tested"],
                "heldout": row["far"],
                "choice": comparison,
            }
        start += n
    raise ValueError("choose a recorded family with --family")


def sequence_for_demo(owner: Agent, link: Data, c: Data, f: score.Law, m: Data, row: Data) -> Data:
    from ..transfer_review import sequence

    require(link["source"] == owner.version, "changed learning sequence")
    result = sequence.run(
        m["seed"],
        c,
        f,
        row["agent"]["hints"],
        {"runs": row["agent"]["waves"]},
        cases.KINDS.index(c["family"]),
    )
    require(result == link, "changed decision")
    return result


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "mode", choices=("seal", "publish", "verify", "demo"), default="verify", nargs="?"
    )
    p.add_argument("--round", choices=ROUNDS, default="E")
    p.add_argument("--family", choices=cases.KINDS)
    p.add_argument("--cognix", action="store_true")
    p.add_argument("--max-calls", type=int, default=0)
    a = p.parse_args()
    if a.mode == "publish":
        if not a.cognix or not 1 <= a.max_calls <= LIMIT:
            p.error(f"need --cognix --max-calls 1..{LIMIT}")
    elif a.cognix or a.max_calls:
        p.error("offline mode")
    if a.mode == "seal":
        register()
    elif a.mode == "demo":
        print(release.pretty(demo(a.round, a.family)))
    else:
        s = run(online=a.cognix, cap=a.max_calls)
        if not s["ready"]:
            print("Failed", [k for k, v in s["gates"].items() if not v])
            raise SystemExit(1)


if __name__ == "__main__":
    main()
