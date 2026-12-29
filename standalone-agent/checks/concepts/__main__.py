"""Seal the offline transfer study before scoring. Verify is strictly read-only to the archive."""

from __future__ import annotations

import argparse
from hashlib import sha256
import json
from pathlib import Path
import secrets
from typing import Any

from . import boundaries, challenges, files, formation, streams, study
from .cases import CRITERION, Data, cohort, labels
from .formation import ROOT
from .oracle import require
from .study import digest, encoded

HERE = Path(__file__).resolve().parent
SEAL = HERE / "sealed.json"
PILOT = 7


def sources() -> dict[str, str]:
    paths = [
        HERE / "PROTOCOL.md",
        ROOT / "checks/__init__.py",
        ROOT / "checks/inquiry/__init__.py",
        ROOT / "checks/inquiry/cases.py",
        formation.ORIGINAL,
        ROOT / "examples/inquiry/remember.json",
        ROOT / "tests/test_concepts.py",
        ROOT / "tests/test_concept_episode.py",
    ]
    for folder in (ROOT / "decision_agent", ROOT / "inquiry", ROOT / "concepts", HERE):
        paths.extend(folder.glob("*.py"))
    paths.extend((ROOT / "examples/concepts").glob("*.json"))
    return {
        p.relative_to(ROOT).as_posix(): sha256(p.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
        for p in sorted(paths)
    }


def materials(seed: int) -> Data:
    return {
        "seed": seed,
        "pairs": digest(list(cohort(seed))),
        "streams": digest(list(streams.streams(seed))),
        "files": digest(files.material(seed)),
    }


def validate() -> Data:
    seal = json.loads(SEAL.read_text("utf8"))
    require(seal["sources"] == sources(), "study or source changed")
    rounds = seal["rounds"]
    require(
        set(rounds) == {"A", "B"} and len({PILOT, *(r["seed"] for r in rounds.values())}) == 3,
        "missing or repeated test round",
    )
    for r in rounds.values():
        require(r == materials(r["seed"]), "different material")
    return seal


def write_or_compare(path: Path, data: str, write: bool) -> None:
    if write:
        with path.open("x", encoding="utf8", newline="\n") as f:
            f.write(data)
    else:
        require(path.read_text("utf8") == data, "changed evidence in " + path.name)


def pretty(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + "\n"


def fixed() -> Data:
    return {
        **formation.fixed(),
        "authority": boundaries.all_priors(),
        "controls": boundaries.controls(),
        "silent": challenges.silent(),
    }


def round_result(key: str, seed: int, write: bool | None) -> Data:
    result: Data = {}
    for part, runner in (("pairs", study.batch), ("streams", streams.batch), ("files", files.run)):
        summary, rows = runner(seed)
        if write is not None:
            write_or_compare(
                HERE / f"round-{key}-{part}.jsonl", "".join(encoded(r) + "\n" for r in rows), write
            )
        result[part] = {**summary, "digest": digest(rows), "rows": len(rows)}
        print(key, part, encoded(summary), flush=True)
    enabled = challenges.churn(seed)
    disabled = challenges.churn(seed, pause=False)
    require(enabled["cold"] == disabled["cold"], "unmatched churn tasks")
    result["churn"] = {"pause": enabled, "immediate": disabled}
    print(key, "churn", encoded(result["churn"]), flush=True)
    flow = result["streams"]
    result["gates"] = {
        "stable_net": result["pairs"]["net_saved"] > 0,
        "continuous_net": flow["net_saved"] > 0,
        "formation_and_replacement": flow["initial_match"] == flow["final_match"] == flow["streams"]
        and "None" not in flow["withdrawal_delay"]
        and "None" not in flow["replacement_delay"],
        "cost_of_churn": enabled["net_saved"] > disabled["net_saved"],
    }
    return result


def demo(seed: int, case: int) -> Data:
    """A post-decision view of a single trajectory, including true changes for inspection."""
    trace = streams.follow(list(streams.streams(seed))[case - 1])
    return {k: v for k, v in trace.items() if k not in ("steps", "materials", "tip")}


def public_example(seed: int, case: int, job: int) -> Data:
    c = list(cohort(seed))[case - 1]
    past = []
    for t in c["sources"]:
        past.append(
            {
                "scope": t["scope"],
                "criterion": CRITERION,
                "fields": t["fields"],
                "observations": [[r["x"], y] for r, y in zip(t["items"], labels(c, t))],
            }
        )
    return {"past": past, "target": c["targets"][job - 1]["card"]}


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "mode",
        nargs="?",
        choices=["pilot", "seal", "publish", "verify", "example", "demo"],
        default="verify",
    )
    p.add_argument("--round", choices=["A", "B"], default="A")
    p.add_argument("--case", type=int, choices=range(1, 17), default=1)
    p.add_argument("--job", type=int, choices=range(1, 25), default=1)
    args = p.parse_args()
    if args.mode == "pilot":
        print("fixed", encoded(fixed()), flush=True)
        print(round_result("pilot", PILOT, None)["gates"])
        return
    if args.mode == "seal":
        require(not SEAL.exists(), "previous seal exists")
        pair = secrets.SystemRandom().sample(range(100000, 2**31), 2)
        frozen = {"sources": sources(), "rounds": {k: materials(s) for k, s in zip("AB", pair)}}
        write_or_compare(SEAL, pretty(frozen), True)
        require(validate() == frozen, "seal readback")
        print("Sealed", digest(frozen))
        return
    seal = validate()
    if args.mode in ("example", "demo"):
        seed = seal["rounds"][args.round]["seed"]
        view = (
            demo(seed, args.case)
            if args.mode == "demo"
            else public_example(seed, args.case, args.job)
        )
        print(pretty(view))
        return
    write = args.mode == "publish"
    if write:
        require(
            not (HERE / "summary.json").exists()
            and not list(HERE.glob("round-*.jsonl"))
            and not (HERE / "failure.json").exists(),
            "evidence already exists",
        )
    stage = "fixed"
    try:
        summary: Data = {"seal": digest(seal), "fixed": fixed(), "rounds": {}}
        print("fixed", encoded(summary["fixed"]), flush=True)
        for stage, cfg in seal["rounds"].items():
            summary["rounds"][stage] = round_result(stage, cfg["seed"], write)
        summary["ready"] = all(all(r["gates"].values()) for r in summary["rounds"].values())
        write_or_compare(HERE / "summary.json", pretty(summary), write)
        print("Published" if write else "Verified", digest(summary), "ready", summary["ready"])
        require(summary["ready"], "one or more gates failed")
    except Exception as error:
        if write:
            write_or_compare(
                HERE / "failure.json",
                pretty(
                    {
                        "stage": stage,
                        "exception": type(error).__name__,
                        "message": str(error),
                        "seal": digest(seal),
                    }
                ),
                True,
            )
        raise


if __name__ == "__main__":
    main()
