"""Freeze the common conditions, validate the contrasts, and archive every paid attempt."""

from __future__ import annotations
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import platform
import subprocess
import sys

from comparison.broker import load, save
from comparison.wire import encode
from decision_agent.model import parse_json
from discovery.record import digest
from engineering.bridge import Book, connection, safe
from engineering.runner import NODE, Data, failures, run_tests
from engineering.workspace import revision
from checks.engineering.ledger import locked as prior, write_json, check, text_hash, binary_hash
from responsibility.proposals import design, implementation
from responsibility.localize import hunks, mix
from .campaign import schedule, play
from .corpus import ALL, get
from .sources import HERE
from .variants import paired

HOME = HERE.parents[1]
MAIN = HOME / "runs" / "responsibility-v1"
SEAL = HERE / "seal.json"
RECEIPTS = HERE / "receipts.jsonl"
RECORDS = MAIN / "blocks"
CAP = 425
STOP = 1_950_000


def binding() -> Data:
    from decision_agent.cognix import _runtime

    c = connection()
    check(c == prior()["connection"], "requires the same saved deployment as stage six")
    return {
        "connection": c,
        "electron": binary_hash(_runtime()),
        "providers": text_hash(HOME.parent / "desktop/providers.cjs"),
        "python": platform.python_version(),
        "platform": sys.platform,
        "node": subprocess.check_output([NODE, "-v"]).decode().strip(),
        "node_sha256": binary_hash(Path(NODE)),
    }


def sources() -> dict[str, str]:
    p = prior()
    paths = {HOME / name for name in p["files"]}
    for folder in (
        HERE,
        HOME / "responsibility",
        HOME / "inquiry",
        HOME / "checks/engineering_review",
    ):
        paths.update(folder.glob("*.py"))
        paths.update(folder.glob("*.cjs"))
    for name in (
        "checks/engineering/seal.json",
        "checks/engineering/receipts.jsonl",
        "checks/engineering_edges.py",
        "checks/engineering_review/repository.json",
        "checks/responsibility/sources.json",
        "checks/responsibility/PROTOCOL.md",
        "checks/responsibility/THIRD-PARTY-NOTICES.txt",
        "tests/test_responsibility.py",
    ):
        paths.add(HOME / name)
    return {p.relative_to(HOME).as_posix(): text_hash(p) for p in sorted(paths)}


def calibrate(name: str, run=run_tests) -> Data:
    t = get(name)
    tests = {**t.public, **t.fixed, **t.hidden}
    check(
        len(t.fixed) == 4 and len(tests) == len(t.public) + len(t.fixed) + len(t.hidden),
        "suite collision",
    )
    check(safe(implementation(t.change(t.base))), "unsafe input")

    def audit(files):
        result = run(files, tests)
        return {
            "revision": revision(files),
            **{
                k: failures({i: result[i] for i in suite})
                for k, suite in (("public", t.public), ("fixed", t.fixed), ("hidden", t.hidden))
            },
        }

    old = audit(t.base)
    check(old["public"], "unchanged code satisfies task: " + name)
    out = {
        "base": old,
        "suites": {
            k: len(s) for k, s in (("public", t.public), ("fixed", t.fixed), ("hidden", t.hidden))
        },
    }
    for label, fault in (("fault", True), ("control", False)):
        f = paired(name, fault)
        c = t.change(f)
        parts = hunks(t.base, f)
        check(
            mix(c, parts, "0" * len(parts)) == t.base and mix(c, parts, "1" * len(parts)) == f,
            "bad intervention",
        )
        check(safe(design(c)), "unsafe question")
        a = audit(f)
        check(
            not a["public"] and bool(a["hidden"]) == fault and (fault or not a["fixed"]),
            "bad pair: " + name,
        )
        out[label] = {**a, "binding": c.binding(), "hunks": len(parts)}
    return out


def validated() -> Data:
    with ThreadPoolExecutor(5) as pool:
        results = dict(zip(ALL, pool.map(calibrate, ALL), strict=True))
    check(
        len({p[k]["revision"] for p in results.values() for k in ("fault", "control")})
        == 2 * len(ALL),
        "duplicate calibration copy",
    )
    return results


def protocol() -> Data:
    return {
        "name": "responsibility-v1",
        "files": sources(),
        "trials": [t.describe() for t in schedule()],
        "call_cap": CAP,
        "token_stop": STOP,
        "max_output": 6144,
        "workers": 1,
        "probes": [3, 1],
        "model_repairs": 1,
        "local_reversions": 4,
        "interpolations": 3,
    }


def seal() -> None:
    check(not MAIN.exists() and not SEAL.exists() and not RECEIPTS.exists(), "already started")
    manifest = {**protocol(), **binding(), "calibration": validated()}
    check(safe(manifest), "unsafe metadata")
    write_json(SEAL, manifest)
    print("sealed", len(manifest["trials"]), digest(manifest))


def locked(online: bool = False) -> Data:
    manifest = parse_json(SEAL.read_text("utf8"))
    expected = protocol()
    if online:
        expected.update(binding())
    for k, v in expected.items():
        check(digest(manifest[k]) == digest(v), "different " + k)
    return manifest


def verify() -> None:
    manifest = locked()
    check(manifest["calibration"] == validated(), "different calibration")
    print("verified", len(manifest["calibration"]), "pairs", digest(manifest))


def collect(limit: int) -> None:
    check(1 <= limit <= CAP and not RECEIPTS.exists(), "closed or invalid allowance")
    manifest = locked(True)
    book = Book(MAIN, manifest, limit)
    RECORDS.mkdir(exist_ok=True)
    plan = schedule()
    for trial in plan:
        p = RECORDS / (trial.key + ".json")
        if p.exists():
            data = load(p)
            check(
                data["contract"] == book.contract and data["trial"] == trial.describe(),
                "other block",
            )
            continue
        if book.sent >= limit or book.count >= CAP or book.tokens >= STOP:
            print("allowance reached", book.sent, book.count, book.tokens)
            return
        print(f"{trial.index}/{len(plan)} {trial.key}", end=" ", flush=True)
        row, _ = play(trial, book.ask, book.contract)
        check(safe(row), "unsafe receipt")
        save(p, row)
        errors = [a["reply"]["error"] for a in row["calls"] if "error" in a["reply"]]
        print(
            len(row["calls"]),
            errors or ("screened" if not row["arms"] else "complete"),
            "total",
            book.count,
            book.tokens,
            flush=True,
        )
        if any(
            e.startswith("http-")
            or e in ("transport", "stale", "input", "bridge", "unresolved", "redacted")
            for e in errors
        ):
            raise ValueError("retained request failure; inspect service before continuing")


def check_call(a: Data) -> None:
    d = a["reply"]
    for k in ("total_tokens", "input_tokens", "output_tokens", "ms"):
        if k in d:
            check(type(d[k]) is int and d[k] >= 0, "invalid usage")
    check(type(a["us"]) is int and a["us"] >= 0, "bad duration")
    if "total_tokens" in d:
        check(d["input_tokens"] + d["output_tokens"] == d["total_tokens"], "provider total differs")
    check(
        not (
            set(d) - {"plan", "error", "end", "total_tokens", "input_tokens", "output_tokens", "ms"}
        ),
        "unknown model field",
    )
    check(len(set(d) & {"plan", "error", "end"}) == 1, "ambiguous model response")


def audit(row: Data, expected: str, trial) -> None:
    check(
        row["contract"] == expected and row["trial"] == trial.describe() and safe(row),
        "invalid block",
    )
    for a in row["calls"]:
        check_call(a)


def archive() -> None:
    expected = digest(locked())
    paid = {p.stem: load(p) for p in (MAIN / "calls").glob("*.reply")}
    check(set(paid) == {p.stem for p in (MAIN / "calls").glob("*.debit")}, "unresolved attempt")
    rows = []
    for trial in schedule():
        row = load(RECORDS / (trial.key + ".json"))
        audit(row, expected, trial)
        for a in row["calls"]:
            d = a["debit"]
            stem = "-".join([trial.key, str(d["stage"]), str(d["turn"])])
            physical = paid.pop(stem)
            check(
                physical == {k: a[k] for k in ("us", "debit", "reply")}
                and d == load(MAIN / "calls" / (stem + ".debit")),
                "modified call",
            )
        rows.append(row)
    check(not paid and len(list(RECORDS.glob("*.json"))) == len(rows), "orphan attempt")
    with RECEIPTS.open("x", encoding="utf8", newline="\n") as f:
        for row in rows:
            f.write(encode({"digest": digest(row), "data": row}) + "\n")
    print("records", len(rows), text_hash(RECEIPTS))


def records() -> list[Data]:
    expected = digest(locked())
    rows = []
    n = total = 0
    for trial, line in zip(schedule(), RECEIPTS.read_text("utf8").splitlines(), strict=True):
        entry = parse_json(line)
        row = entry["data"]
        check(entry["digest"] == digest(row), "changed receipt")
        audit(row, expected, trial)
        for a in row["calls"]:
            check(n < CAP and total < STOP, "over budget")
            n += 1
            total += a["reply"].get("total_tokens", 0)
        rows.append(row)
    return rows
