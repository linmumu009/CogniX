"""Create and run a sealed comparison. Run from the standalone-agent directory."""

from __future__ import annotations

import argparse
import hashlib
import json
import secrets
from datetime import datetime, timezone
from pathlib import Path
from random import Random
from time import perf_counter_ns

from copy_agent.files import Data, owner, require, stamp
from decision_agent.cognix import study_connection

from .broker import Book, elapsed, load, save
from .domain import fixture
from .episode import Trial
from .fixed import MODES, compare
from .native import CLIENTS, ROOT, binaries
from .recovery import snapshots

PROTOCOL = ROOT / "checks/field/PROTOCOL.md"
TOOLS = ("native", "mcp", "episode", "domain", "broker", "fixed", "wire", "recovery", "study")
LIMIT = 174
STOP_TOKENS = 475000


def files() -> dict[str, str]:
    paths = [
        PROTOCOL,
        ROOT / "checks/study_audit.py",
        ROOT / "cognix/connection.cjs",
        ROOT / "cognix/study.cjs",
        ROOT / "cognix/field.cjs",
        ROOT / "cognix/desktop.cjs",
        ROOT / "examples/review.json",
        *[ROOT / "comparison" / (n + ".py") for n in TOOLS],
    ]
    for sub in ("decision_agent", "copy_agent", "proposal_agent"):
        paths.extend(sorted((ROOT / sub).glob("*.py")))
    return {
        p.relative_to(ROOT)
        .as_posix(): hashlib.sha256(p.read_bytes().replace(b"\r\n", b"\n"))
        .hexdigest()
        for p in paths
    }


def releases() -> dict[str, list[str]]:
    return {
        name: [hashlib.sha256(p.read_bytes()).hexdigest() for p in binaries(name)]
        for name in CLIENTS
    }


def generate(seed: int) -> Data:
    rng = Random(seed)
    cases: list[Data] = []
    for block in range(8):
        for family in rng.sample([0, 1, 2], 3):
            i = len(cases) + 1
            n = rng.randrange(2**31)
            task = fixture(n, family)
            arms = ["simple", "plain", "checked"]
            if block < 2:
                arms.extend(CLIENTS)
            rng.shuffle(arms)
            cases.append(
                {
                    "id": f"t{i:02d}",
                    "seed": n,
                    "family": family,
                    "side": rng.randrange(2),
                    "seal": task.seal(),
                    "order": arms,
                }
            )
    fixed = rng.sample(range(2**30, 2**31), 40)
    require(len(set(x["seed"] for x in cases)) == 24, "duplicate instance")
    return {
        "seed": seed,
        "cases": cases,
        "decisions": fixed,
        "call_cap": LIMIT,
        "usage_stop": STOP_TOKENS,
    }


def freeze(target: Path) -> None:
    require(
        not target.exists() and target.parent == (ROOT / "runs").resolve(), "use a new runs folder"
    )
    target.mkdir()
    (target / ".owner").write_bytes(b"1")
    conditions = {
        "timed_utc": datetime.now(timezone.utc).isoformat(),
        "sources": files(),
        "clients": releases(),
        "model": "aliyun/qwen4-max/openai-responses",
        "output_cap": 4608,
    }
    save(target / "conditions.json", conditions)
    spec = generate(secrets.randbits(48))
    sealed = {
        "conditions": conditions,
        "tasks": spec,
        "opened_utc": datetime.now(timezone.utc).isoformat(),
    }
    save(target / "sealed.json", sealed)
    print(
        "frozen", stamp(sealed), len(spec["cases"]), len(spec["decisions"]) * len(MODES), flush=True
    )


def fixed_run(target: Path, spec: Data) -> None:
    path = target / "fixed.json"
    if not path.exists():
        rows = [compare(seed, m) for seed in spec["decisions"] for m in MODES]
        save(path, {"decisions": rows, "journals": snapshots()})
    print("fixed", len(load(path)["decisions"]), flush=True)


def progress(target: Path, spec: Data) -> None:
    completed = []
    for case in spec["cases"]:
        for name in case["order"]:
            path = target / (case["id"] + "-" + name) / "result.json"
            if path.exists():
                row = load(path)
                completed.append([row["id"], row["arm"], row["status"]])
    receipts = [load(f) for f in (target / "calls").glob("*.answer")]
    print(
        json.dumps(
            {
                "finished": len(completed),
                "last": completed[-5:],
                "failures": [r for r in completed if r[-1] != "delivered"],
                "requests": len(list((target / "calls").glob("*.debit"))),
                "replies": len(receipts),
                "tokens": sum(r["reply"].get("total_tokens", 0) for r in receipts),
            }
        )
    )


def conduct(target: Path, sealed: Data, requests: int) -> None:
    require(1 <= requests <= LIMIT, "explicit model request allowance needed")
    require(sealed["conditions"]["clients"] == releases(), "native executable changed")
    spec = sealed["tasks"]
    selected = study_connection()
    require("route" in selected, "desktop selection unavailable")
    require(
        "/".join(selected[k] for k in ("provider", "model", "protocol"))
        == sealed["conditions"]["model"],
        "model changed",
    )
    location = target / "binding.json"
    if not location.exists():
        save(location, selected)
    require(load(location) == selected, "connection changed")
    book = Book(target, selected["route"], {**spec, "seal": stamp(sealed)}, requests)
    for case in spec["cases"]:
        started = perf_counter_ns()
        task = fixture(case["seed"], case["family"])
        require(task.seal() == case["seal"], "changed material")
        setup = elapsed(started)
        for name in case["order"]:
            folder = target / (case["id"] + "-" + name)
            where = folder / "result.json"
            if where.exists():
                past = load(where)
                require(past["arm"] == name and past["id"] == case["id"], "mismatched result")
                continue
            require(not folder.exists(), "interrupted trial, do not repeat paid work")
            if name != "simple" and (
                min(requests - book.sent, LIMIT - book.count) < 3 or book.tokens >= STOP_TOKENS
            ):
                print("allowance reached", book.count, book.tokens, flush=True)
                return
            trial = Trial(folder, task, case, name)
            if name == "simple":
                trial.deterministic()
            elif name in CLIENTS:
                trial.native(book)
            else:
                trial.direct(book)
            row = trial.finish()
            row["fixture_us"] = setup
            save(where, row)
            print(
                case["id"],
                name,
                row["status"],
                row["reasons"],
                len(trial.calls),
                round(row["duration_us"] / 1e6, 2),
                book.count,
                book.tokens,
                flush=True,
            )
            if row["status"] in (
                "bridge",
                "route",
                "stale",
                "http-401",
                "http-403",
                "http-429",
                "unresolved",
            ):
                print("connection stop; counted trial retained", flush=True)
                return


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("command", choices=["freeze", "run", "fixed", "status"])
    ap.add_argument("folder", type=Path)
    ap.add_argument("--requests", type=int, default=0)
    ap.add_argument("--cognix", action="store_true")
    args = ap.parse_args()
    home = args.folder.resolve()
    if args.command == "freeze":
        freeze(home)
        return
    sealed = load(home / "sealed.json")
    if args.command == "status":
        progress(home, sealed["tasks"])
        return
    with owner(home):
        require(home.parent == (ROOT / "runs").resolve(), "outside runs")
        require(sealed["conditions"]["sources"] == files(), "protocol or source changed")
        require(generate(sealed["tasks"]["seed"]) == sealed["tasks"], "manifest changed")
        if args.command == "fixed":
            fixed_run(home, sealed["tasks"])
        else:
            require(args.cognix, "desktop disabled")
            conduct(home, sealed, args.requests)


if __name__ == "__main__":
    main()
