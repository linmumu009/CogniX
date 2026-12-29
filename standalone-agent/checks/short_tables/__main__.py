"""Offline stage 5D comparison after the three sealed experiments. No provider path."""

from __future__ import annotations

import argparse
from hashlib import sha256
from pathlib import Path
import secrets

from discovery.record import Data, digest, encode, load
from ..concepts.oracle import require
from ..discovery import release
from ..relations import __main__ as parent
from . import coverage, prices, recurrent, trials

ROOT = release.ROOT
HERE = Path(__file__).resolve().parent
SEAL = HERE / "sealed.json"
REPORT = HERE / "summary.json"
PARENT = "42e829a9a9507188551d72e4b7392823b9b0190da65d224ac69ed2bd6f370439"
ROUNDS = ("G", "H")


def sources() -> dict[str, str]:
    paths = [
        HERE / "PROTOCOL.md",
        ROOT / "short_table.py",
        ROOT / "tests/test_reflection.py",
        parent.REPORT,
        parent.SEAL,
    ]
    paths.extend(HERE.glob("*.py"))
    paths.extend((ROOT / "reflection").glob("*.py"))
    paths.extend(parent.HERE.glob("round-*"))
    return {
        p.relative_to(ROOT).as_posix(): sha256(p.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
        for p in sorted(paths)
    }


def material(seed: int) -> Data:
    return {"seed": seed, "hash": digest(list(trials.courses(seed)))}


def seal() -> None:
    require(not SEAL.exists() and not REPORT.exists(), "already frozen")
    seeds = secrets.SystemRandom().sample(range(2**33, 2**34), 2)
    plan = {
        "parent": PARENT,
        "sources": sources(),
        "rounds": {k: material(s) for k, s in zip(ROUNDS, seeds)},
    }
    release.put(SEAL, release.pretty(plan), True)
    print("Registered", digest(validate()))


def validate() -> Data:
    plan = load(SEAL)
    prior = load(parent.REPORT)
    require(
        digest(parent.validate()) == prior["registration"]
        and prior["ready"]
        and digest(prior) == PARENT == plan["parent"],
        "changed parent",
    )
    require(plan["sources"] == sources(), "changed offline extension")
    rounds = plan["rounds"]
    require(
        tuple(rounds) == ROUNDS and len({a["seed"] for a in rounds.values()}) == 2, "missing rounds"
    )
    for k, m in rounds.items():
        seed = m["seed"]
        require(2**33 <= seed < 2**34 and m == material(seed), "different work")
    return plan


def gains() -> list[tuple[str, str]]:
    return [
        (tag, row["family"])
        for tag in parent.ROUNDS
        for row in parent.read(tag, "trials")
        if row["extra"]
    ]


def changes(seed: int) -> list[Data]:
    records = []
    for j, (tag, family) in enumerate(gains()):
        owner, law, key = recurrent.acquired(tag, family)
        for i, operation in enumerate(("xor", "and", "or")):
            result = recurrent.run(owner, seed + 3 * j + i, law, key, operation)
            records.append({"round": tag, "family": family, **result})
    return records


def comparison(rows: list[Data]) -> Data:
    stats: Data = {}
    for k in ("fixed_low", "fixed_high", "learned_low", "learned_high"):
        members = [r[k] for r in rows]
        stats[k] = {
            "asks": sum(q["first"] is not None for q in members),
            "worlds": {
                kind: {
                    metric: sum(t["outcomes"][kind][metric] for t in members)
                    for metric in ("cost", "fee", "early", "retired")
                }
                for kind in ("stable", "repeat", "other")
            },
        }
    return {
        "cases": len(rows),
        "inferred": sum(bool(r["history"]["learned"]) for r in rows),
        "digest": digest(rows),
        "setup": sum(r["history"]["exposure"] + r["history"]["retrain"] for r in rows),
        **stats,
    }


def experiment(publish: bool) -> Data:
    plan = validate()
    if publish:
        require(not REPORT.exists(), "immutable publication")
    all_tables = [coverage.exhaustive(n) for n in (2, 3, 4)]
    print("Small tables", sum(s["represented"] for s in all_tables), flush=True)
    price = prices.evaluate()
    revisit = trials.revisit(load(parent.SEAL)["trials"])
    print("Revisit", [(s["exact"], s["cost"]) for s in revisit.values()], flush=True)
    summaries = {}
    checks = {
        "complete_index": all(t["represented"] == t["both"] == t["total"] for t in all_tables),
        "earlier": all(t["exact"] == 9 for t in revisit.values()),
        "audit": price["problems"] == 112 and price["states"] >= 112,
    }
    for k, m in plan["rounds"].items():
        rows = []
        for i, c in enumerate(trials.courses(m["seed"])):
            rows.append(trials.evaluate(c))
            if (i + 1) % 8 == 0:
                print(k, "new work", i + 1, flush=True)
        evidence = changes(m["seed"])
        for label, body in (("trials", rows), ("changes", evidence)):
            release.put(
                HERE / f"round-{k}-{label}.jsonl", "".join(encode(r) + "\n" for r in body), publish
            )
        balance = comparison(evidence)
        total = trials.totals(rows)
        baseline = balance["fixed_high"]
        memory = balance["learned_high"]
        sums = lambda stats: sum(stats["worlds"][x]["cost"] for x in ("stable", "repeat", "other"))
        checks.update(
            {
                k + "_heldout": total["cases"] == 32
                and total["jobs"] == 4608
                and total["with"]["exact"] >= 28
                and not total["with"]["incorrect"],
                k + "_benefit": total["with"]["exact"] > total["without"]["exact"]
                and total["with"]["cost"] < total["without"]["cost"],
                k + "_repeat": balance["cases"] == 9
                and memory["worlds"]["repeat"]["early"] > baseline["worlds"]["repeat"]["early"]
                and memory["worlds"]["repeat"]["early"] >= 7,
                k + "_choice": not memory["worlds"]["stable"]["retired"]
                and memory["asks"] > balance["learned_low"]["asks"]
                and sums(memory) < sums(baseline),
            }
        )
        summaries[k] = {
            "results": total,
            "modes": {
                mode: trials.totals([r for r in rows if r["mode"] == mode]) for mode in trials.MODES
            },
            "detail": digest(rows),
            "recurrence": balance,
        }
        print(
            k,
            "exact",
            total["with"]["exact"],
            "earlier",
            total["without"]["exact"],
            "repeat",
            memory["worlds"]["repeat"]["early"],
            flush=True,
        )
    skew = trials.skewed(90871)
    require(skew["exceptions"] == ["00000000000"], "wrong adverse control")
    report = {
        "registration": digest(plan),
        "bounded": all_tables,
        "prices": price,
        "revisit": revisit,
        "rounds": summaries,
        "skewed": skew,
        "checks": checks,
        "ready": all(checks.values()),
    }
    release.put(REPORT, release.pretty(report), publish)
    print(
        "Published" if publish else "Verified",
        "comparison",
        digest(report),
        "ready",
        report["ready"],
    )
    return report


def demo(tag: str) -> None:
    plan = validate()
    a = load(REPORT)
    require(a["registration"] == digest(plan), "changed evaluation")
    items = [
        release.parse_json(s)
        for s in (HERE / f"round-{tag}-changes.jsonl").read_text("utf8").splitlines()
    ]
    require(digest(items) == a["rounds"][tag]["recurrence"]["digest"], "changed example")
    r = items[0]
    owner, law, key = recurrent.acquired(r["round"], r["family"])
    actual = recurrent.run(owner, plan["rounds"][tag]["seed"], law, key, r["operation"])
    require(
        actual == {k: v for k, v in r.items() if k not in ("round", "family")}, "different example"
    )
    print(release.pretty(r))


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "mode", choices=("seal", "publish", "verify", "demo"), nargs="?", default="verify"
    )
    p.add_argument("--round", choices=ROUNDS, default="G")
    a = p.parse_args()
    if a.mode == "seal":
        seal()
    elif a.mode == "demo":
        demo(a.round)
    else:
        result = experiment(a.mode == "publish")
        if not result["ready"]:
            print("Failed", [k for k, v in result["checks"].items() if not v])
            raise SystemExit(1)


if __name__ == "__main__":
    main()
