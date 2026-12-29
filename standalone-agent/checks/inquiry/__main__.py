"""Run or reproduce the predeclared fifth-stage trials, entirely offline."""

from __future__ import annotations

import argparse
from hashlib import sha256
import json
from pathlib import Path
import secrets
from typing import Any

from .cases import erasures, probes, switches
from .oracle import Data, require
from .transfer import JOURNAL, archived
from .verification import ROOT, batch, fixed

HERE = Path(__file__).resolve().parent
SEAL = HERE / "sealed.json"
PILOT = 7


def encoded(value: Any) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def digest(value: Any) -> str:
    return sha256(encoded(value).encode("utf8")).hexdigest()


def sources() -> dict[str, str]:
    paths = [ROOT / "__main__.py", HERE / "PROTOCOL.md", ROOT / "tests/test_inquiry.py", JOURNAL]
    for folder in (ROOT / "decision_agent", ROOT / "inquiry", HERE):
        paths.extend(folder.glob("*.py"))
    paths.extend((ROOT / "examples/inquiry").glob("*.json"))
    return {
        f.relative_to(ROOT).as_posix(): sha256(f.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
        for f in sorted(paths)
    }


def materials(seed: int) -> Data:
    return {
        "seed": seed,
        "handoffs": digest(list(erasures(seed))),
        "probes": digest(list(probes(seed))),
        "screens": digest(list(switches(seed))),
    }


def validate(seal: Data) -> None:
    require(seal["sources"] == sources(), "program, protocol or source material changed")
    rounds = seal["rounds"]
    require(set(rounds) == {"A", "B"}, "missing held-out round")
    require(len({PILOT, rounds["A"]["seed"], rounds["B"]["seed"]}) == 3, "reused seeds")
    for item in rounds.values():
        require(item == materials(item["seed"]), "task or hidden response changed")


def file(path: Path, content: str, write: bool) -> None:
    if write:
        with path.open("x", encoding="utf8", newline="\n") as dest:
            dest.write(content)
    else:
        require(path.read_text(encoding="utf8") == content, f"different evidence in {path.name}")


def pretty(data: Data) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "operation",
        nargs="?",
        choices=["pilot", "seal", "publish", "verify", "example"],
        default="verify",
    )
    ap.add_argument("--arm", default="no_pending", choices=["priority", "no_pending", "no_expiry"])
    args = ap.parse_args()
    if args.operation == "example":
        print(json.dumps(archived(args.arm), ensure_ascii=True))
        return
    if args.operation == "seal":
        require(not SEAL.exists(), "a seal already exists")
        seeds = secrets.SystemRandom().sample(range(100_000, 2**31), 2)
        stamp = {"sources": sources(), "rounds": {k: materials(s) for k, s in zip("AB", seeds)}}
        validate(stamp)
        file(SEAL, pretty(stamp), True)
        print("Frozen before scoring", digest(stamp))
        return
    if args.operation == "pilot":
        print("Pilot", digest(fixed()), encoded(batch(PILOT)[0]))
        return

    seal = json.loads(SEAL.read_text(encoding="utf8"))
    validate(seal)
    report: Data = {"seal": digest(seal), "fixed": fixed(), "rounds": {}}
    write = args.operation == "publish"
    for key, config in seal["rounds"].items():
        summary, rows = batch(config["seed"])
        data = "".join(encoded(r) + "\n" for r in rows)
        file(HERE / f"round-{key}.jsonl", data, write)
        report["rounds"][key] = {**summary, "digest": digest(rows)}
        print(key, encoded(summary), flush=True)
    file(HERE / "summary.json", pretty(report), write)
    print("Verified" if not write else "Saved", digest(report))


if __name__ == "__main__":
    main()
