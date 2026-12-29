"""Freeze materials before requests. Replay raw responses and recompute every decision."""

from __future__ import annotations

from hashlib import sha256
import json
from pathlib import Path
import secrets

from decision_agent.model import parse_json
from discovery.record import Data, digest, encode, load
from ..concepts.oracle import require
from . import (
    bellman,
    blind,
    calibration,
    history,
    legacy,
    pairs,
    performance,
    physical,
    search,
    suspicion,
    worlds,
)

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SEAL = HERE / "sealed.json"
SUMMARY = HERE / "summary.json"
ERRATUM = HERE / "erratum.json"
REGISTERED = "5a1340fdfe9c10e4eb6d751ca29f5d4e4f429f44c247b9385c35794eaa759026"
ROUNDS = ("A", "B")
CAP = 2 * len(ROUNDS) * len(worlds.RELATIONS)


def sources() -> dict[str, str]:
    paths = [
        HERE / "pilot.json",
        HERE / "PROTOCOL.md",
        ROOT / "cognix/connection.cjs",
        ROOT / "discovery/desktop.cjs",
        ROOT / "checks/__init__.py",
        ROOT / "checks/inquiry_chain.py",
        ROOT / "checks/concepts/sealed.json",
        ROOT / "checks/concepts/round-A-streams.jsonl",
        ROOT / "tests/discovery.test.cjs",
        *list((ROOT / "tests").glob("test_discovery*.py")),
    ]
    for folder in (
        "discovery",
        "decision_agent",
        "inquiry",
        "concepts",
        "checks/inquiry",
        "checks/concepts",
        "checks/discovery",
    ):
        paths.extend((ROOT / folder).glob("*.py"))
    return {
        p.relative_to(ROOT).as_posix(): sha256(p.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
        for p in sorted(paths)
    }


def materials(seed: int, side: int) -> Data:
    return {
        "seed": seed,
        "side": side,
        "courses": digest(list(worlds.courses(seed, side))),
        "paired": digest(list(suspicion.cases(seed))),
        "histories": digest(list(suspicion.cases(seed + 101, 12))),
        "future": digest(list(suspicion.cases(seed + 205))),
    }


def put(path: Path, content: str, write: bool) -> None:
    # A completed file can only ever be matched, never overwritten on resumption.
    if not write or path.exists():
        require(path.read_text("utf8") == content, "changed archive: " + path.name)
    else:
        with path.open("x", encoding="utf8", newline="\n") as f:
            f.write(content)


def pretty(r: Data) -> str:
    return json.dumps(r, sort_keys=True, indent=2, ensure_ascii=False) + "\n"


def seal() -> None:
    from discovery.online import connection

    require(not SEAL.exists() and not SUMMARY.exists(), "already sealed")
    route = connection()
    require(set(route) == {"provider", "protocol", "model", "route"}, "unexpected desktop metadata")
    seeds = secrets.SystemRandom().sample(range(100000, 2**31), len(ROUNDS))
    plan = {
        "sources": sources(),
        "route": route,
        "cap": CAP,
        "rounds": {tag: materials(seeds[i], i) for i, tag in enumerate(ROUNDS)},
    }
    put(SEAL, pretty(plan), True)
    print("Sealed", digest(validate()), route["model"], "maximum", CAP, flush=True)


def validate() -> Data:
    plan = load(SEAL)
    require(digest(plan) == REGISTERED, "changed original registration")
    fix = load(ERRATUM)
    require(
        fix["original"] == REGISTERED
        and set(fix["revised"])
        == {"checks/discovery/release.py", "checks/discovery/calibration.py"},
        "wrong amendment",
    )
    require(
        {**plan["sources"], **fix["revised"]} == sources() and plan["cap"] == CAP,
        "changed implementation or protocol",
    )
    require(list(plan["rounds"]) == list(ROUNDS), "unexpected rounds")
    seeds = set()
    for i, key in enumerate(ROUNDS):
        r = plan["rounds"][key]
        seed = r["seed"]
        require(
            seed >= 100000 and seed not in seeds and r == materials(seed, i), "changed public tasks"
        )
        seeds.add(seed)
    return plan


def fixed() -> Data:
    return {
        "legacy": legacy.run(),
        "blind": blind.run(),
        "history": history.run(),
        "bellman": bellman.exhaustive(49149),
    }


def gates(reference: Data, rounds: list[Data]) -> Data:
    benchmark = reference["legacy"]
    decisions = reference["bellman"]
    a = {
        "past": benchmark["cases"] == benchmark["exact"] == 364,
        "costs": decisions["tariffs"] == 15472
        and decisions["problems"] == 84
        and decisions["asks"] > 0,
        "novelty": sum(r["performance"]["new_exact"] for r in rounds) >= 12,
        "routed": sum(r["routing"]["route_new_exact"] - r["routing"]["new_exact"] for r in rounds)
        >= 2,
        "copies": any(r["xml"]["recovered"] for r in rounds),
    }
    for tag, r in zip(ROUNDS, rounds, strict=True):
        m, v, h, b = r["performance"], r["suspicion"], r["calibration"], r["routing"]
        s, d = v["high_stable"], v["high_drift"]
        a.update(
            {
                tag + "_model": 0 < m["model"]["usable"] <= m["model"]["calls"] <= CAP // 2
                and m["new_exact"] >= 5,
                tag + "_composition": m["composed"] >= 2 and r["combined"] >= 1,
                tag + "_revision": m["recovered"] == m["new_exact"],
                tag + "_savings": m["cost"] < m["local_cost"]
                and b["route_cost"] < min(m["cheap"], m["local_cost"]),
                tag + "_routing": b["route_new_exact"] > b["new_exact"]
                and 0 < b["route_calls"] < m["model"]["calls"],
                tag + "_doubt": v["increasing"] > 0
                and not v["decreasing"]
                and d["value"]["early"] > 0
                and s["value"]["cost"] + d["value"]["cost"]
                < s["never"]["cost"] + d["never"]["cost"]
                and s["value"]["probes"] < s["always"]["probes"],
                tag + "_stops": not (v["empty"] or v["unauthorized"] or v["exhausted"]),
                tag + "_experience": h["changed"] > h["opposite"],
            }
        )
    return a


def evidence(tag: str, kind: str) -> Path:
    return HERE / f"round-{tag}-{kind}.jsonl"


def read_rows(tag: str, kind: str) -> list[Data]:
    return [parse_json(s) for s in evidence(tag, kind).read_text("utf8").splitlines()]


def score(spec: Data, tag: str, tape: performance.Tape, write: bool) -> Data:
    seed, side = spec["seed"], spec["side"]
    summary, rows = performance.batch(seed, side, tape)
    if tag == "A":
        require(
            digest(tape.entries) == load(ERRATUM)["responses_A"], "changed pre-amendment responses"
        )
    print(tag, "exact new", summary["new_exact"], "calls", tape.count, flush=True)
    routing = search.run(seed, side, rows, tape.entries)
    comp = pairs.run(seed, side, tape.entries, rows)
    xml = physical.run(seed, side, tape.entries[: rows[0]["calls"]], rows[0])
    audit, observations = suspicion.run(seed)
    learned = calibration.run(seed)
    reports = {
        "responses": tape.entries,
        "trials": rows,
        "audit": observations,
        "pairs": comp["cases"],
    }
    for name, values in reports.items():
        put(evidence(tag, name), "".join(encode(v) + "\n" for v in values), write)
    return {
        "performance": summary,
        "routing": routing,
        "combined": comp["combined"],
        "suspicion": audit,
        "calibration": learned,
        "xml": xml,
        "digests": {k: digest(v) for k, v in reports.items()},
    }


def run(*, online: bool = False, allowance: int = 0) -> Data:
    plan = validate()
    provider = None
    if online:
        from discovery.online import connection, Ledger

        require(not SUMMARY.exists(), "already published; use offline verify")
        require(connection() == plan["route"], "desktop selection changed")
        provider = Ledger(
            ROOT / "runs" / "discovery-formal" / digest(plan),
            plan["route"]["route"],
            digest(plan),
            CAP,
            allowance,
        )
    result: Data = {"protocol": digest(plan), "erratum": digest(load(ERRATUM)), "rounds": {}}
    for tag in ROUNDS:
        tape = performance.Tape(provider, None if online else read_rows(tag, "responses"))
        result["rounds"][tag] = score(plan["rounds"][tag], tag, tape, online)
    completed = list(result["rounds"].values())
    if provider is not None:
        require(
            sum(r["performance"]["model"]["calls"] for r in completed) == len(provider.index),
            "unaccounted attempts or duplicate questions",
        )
        print(
            "Debits",
            len(provider.index),
            "new",
            provider.sent,
            "reused",
            provider.reused,
            flush=True,
        )
    result["fixed"] = fixed()
    checks = gates(result["fixed"], completed)
    result.update(gates=checks, ready=all(checks.values()))
    put(SUMMARY, pretty(result), online)
    print(
        "Published" if online else "Verified", digest(result), "ready", result["ready"], flush=True
    )
    return result
