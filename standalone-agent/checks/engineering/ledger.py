"""Bind the protocol, deployment and client files before the first live trial."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import platform
import subprocess
import sys
from tempfile import TemporaryDirectory

from comparison.broker import load, save
from comparison.native import CLIENTS, binaries
from comparison.wire import encode
from discovery.record import digest
from engineering.bridge import Book, connection, safe
from engineering.native import prepare
from engineering.runner import Data, NODE, ROOT
from engineering.stage import SECONDS
from engineering.workspace import TOOL_LIMIT
from .design import MAIN, SEAL, RECEIPTS, CALL_CAP, TOKEN_STOP, schedule, execute
from .origins import HERE

HOME = ROOT.parent
VERSIONS = {"codex": "codex-cli 0.117.0", "deepseek": "0.2.3-alpha.4", "zcode": "0.18.4"}
RECORDS = MAIN / "records"


def check(condition: object, reason: str) -> None:
    if not condition:
        raise ValueError(reason)


def text_hash(path: Path) -> str:
    return hashlib.sha256(path.read_text(encoding="utf8").encode("utf8")).hexdigest()


def binary_hash(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def files() -> dict[str, str]:
    # The offline package contains everything on this list. Desktop binaries
    # are pinned separately and are never needed for offline replay.
    paths = [
        HERE / "PROTOCOL.md",
        HERE / "snapshots.json",
        HOME / "cognix/connection.cjs",
        HOME / "copy_agent/files.py",
        HOME / "proposal_agent/ledger.py",
        HOME / "discovery/record.py",
    ]
    for folder in (ROOT, HERE, HOME / "decision_agent", HOME / "comparison"):
        paths.extend(folder.glob("*.py"))
    for pattern in ("*.cjs", "package*.json"):
        paths.extend(ROOT.glob(pattern))
    return {p.relative_to(HOME).as_posix(): text_hash(p) for p in sorted(paths)}


def installations() -> Data:
    from decision_agent.cognix import _runtime

    clients = {}
    for client in CLIENTS:
        paths = binaries(client)
        with TemporaryDirectory() as folder:
            _, env, work = prepare(client, "unused", Path(folder), 12345, "a" * 32)
            value = (
                subprocess.check_output(
                    [*paths, "--version"],
                    env=env,
                    cwd=work,
                    timeout=24,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
                .decode()
                .strip()
            )
        check(value == VERSIONS[client], "different CLI " + client)
        clients[client] = {"version": value, "sha256": [binary_hash(p) for p in paths]}
    return {
        "clients": clients,
        "connection": connection(),
        "electron": binary_hash(_runtime()),
        "providers": text_hash(HOME.parent / "desktop/providers.cjs"),
        "node": subprocess.check_output([NODE, "-v"]).decode().strip(),
        "node_sha256": binary_hash(Path(NODE)),
        "python": platform.python_version(),
        "platform": sys.platform,
    }


def protocol() -> Data:
    return {
        "protocol": "engineering-v1",
        "files": files(),
        "trials": [t.describe() for t in schedule()],
        "call_cap": CALL_CAP,
        "token_stop": TOKEN_STOP,
        "commands": TOOL_LIMIT,
        "seconds": SECONDS,
        "max_output": 6144,
        "workers": 1,
    }


def write_json(path: Path, value: Data) -> None:
    with path.open("x", encoding="utf8", newline="\n") as f:
        f.write(
            json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False) + "\n"
        )


def seal() -> None:
    check(
        not SEAL.exists() and not MAIN.exists() and not RECEIPTS.exists(), "campaign already exists"
    )
    from .preflight import validate

    contract = {**protocol(), **installations(), "calibration": validate()}
    check(safe(contract), "unpublishable metadata")
    write_json(SEAL, contract)
    print(len(contract["trials"]), "trials", digest(contract))


def locked(live: bool = False) -> Data:
    contract = json.loads(SEAL.read_bytes())
    expected = protocol()
    if live:
        expected.update(installations())
    for k, v in expected.items():
        check(digest(contract[k]) == digest(v), "changed " + k)
    return contract


def live(limit: int) -> None:
    check(0 < limit <= CALL_CAP and not RECEIPTS.exists(), "campaign closed or invalid allowance")
    contract = locked(True)
    book = Book(MAIN, contract, limit)
    RECORDS.mkdir(exist_ok=True)
    plan = schedule()
    for i, spec in enumerate(plan, 1):
        path = RECORDS / (spec.key + ".json")
        if path.exists():
            r = load(path)
            check(r["contract"] == book.contract and r["trial"] == spec.describe(), "wrong trial")
            continue
        if book.sent >= limit or book.count >= CALL_CAP or book.tokens >= TOKEN_STOP:
            print("dispatch stopped", book.sent, book.count, book.tokens)
            return
        print(f"{i}/{len(plan)} {spec.key}", end=" ", flush=True)
        record = execute(spec, book)
        check(safe(record), "unsafe trial")
        errors = [s["error"] for s in record["stages"] if s["error"]]
        if "invalid_exchange" in errors and (
            book.sent >= limit or book.count >= CALL_CAP or book.tokens >= TOKEN_STOP
        ):
            raise ValueError("allowance reached during a trial; preserve its prefix")
        data = {"contract": book.contract, **record}
        save(path, data)
        print(
            [len(s["calls"]) for s in record["stages"]],
            errors or "submitted",
            "total",
            book.count,
            book.tokens,
            flush=True,
        )
        if any(
            v.startswith("http-")
            or v
            in (
                "bridge",
                "unresolved",
                "transport",
                "stale",
                "input",
                "invalid_exchange",
                "redacted",
                "missing_ticket",
                "missing_tool",
            )
            for v in errors
        ):
            raise ValueError("saved failure; inspect service before continuing")


def packed() -> list[Data]:
    contract = locked()
    codes = digest(contract)
    paid = {p.stem: load(p) for p in (MAIN / "calls").glob("*.reply")}
    check(paid.keys() == {p.stem for p in (MAIN / "calls").glob("*.debit")}, "unresolved debit")
    rows = []
    for spec in schedule():
        row = load(RECORDS / (spec.key + ".json"))
        check(row["trial"] == spec.describe() and row["contract"] == codes, "different protocol")
        for s in row["stages"]:
            for j, c in enumerate(s["calls"]):
                stem = f"{spec.key}-{s['stage']}-{j}"
                raw = paid.pop(stem)
                check(load(MAIN / "calls" / (stem + ".debit")) == raw["debit"], "changed debit")
                check({**raw, "at": c["at"]} == c, "changed call")
        check(safe(row), "unsafe archive")
        rows.append(row)
    check(not paid and len(list(RECORDS.glob("*.json"))) == len(rows), "orphan records")
    return rows


def archive() -> None:
    rows = packed()
    # Preserve argument key ordering. Replayed function-call strings must
    # match the literal argument strings used in subsequent model turns.
    with RECEIPTS.open("x", encoding="utf8", newline="\n") as out:
        for row in rows:
            out.write(encode({"data": row, "digest": digest(row)}) + "\n")
    print(len(rows), "records", text_hash(RECEIPTS))
