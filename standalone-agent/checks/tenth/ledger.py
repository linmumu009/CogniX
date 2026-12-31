"""Immutable physical debits. Share a response only for byte-identical independent requests."""
from __future__ import annotations
from dataclasses import asdict
import json
from comparison.broker import save, load
from comparison.wire import encode
from checks.engineering.ledger import check, text_hash, installations, write_json, binary_hash
from discovery.record import digest
from engineering.bridge import Book, safe
from engineering.stage import SECONDS
from engineering.workspace import TOOL_LIMIT
from integrated_agent.controller import POLICIES
from integrated_agent.runtime import Runtime, TYPESCRIPT, compiler
from integrated_agent.review import CAP
from integrated_agent.storage import sha
from .design import MAIN, RECORDS, BUDGET, TOKEN_STOP, LIMIT, schedule, execute
from .sources import HERE, ROOT, IDS, catalog
from .tickets import steps

SEAL = HERE / "seal.json"
ARCHIVE = HERE / "receipts.jsonl"
PHYSICAL = HERE / "calls.jsonl"
PATCHES = HERE / "patches.jsonl"


def files():
    paths = []
    for name in (
        "integrated_agent",
        "engineering",
        "comparison",
        "cognix",
        "copy_agent",
        "decision_agent",
        "proposal_agent",
        "discovery",
        "inquiry",
        "responsibility",
        "adjudication",
        "scope_agent",
        "premise_agent",
    ):
        for pattern in ("*.py", "*.cjs", "package*.json"):
            paths.extend((ROOT / name).glob(pattern))
    paths.extend((ROOT / "integrated_agent/example").glob("*.*"))
    for pattern in (
        "*.py",
        "*.js",
        "PROTOCOL.md",
        "calibration.json",
        "visible.json",
        "reserve.json",
        "preflight.json",
    ):
        paths.extend(HERE.glob(pattern))
    paths.extend([p for p in (HERE / "corpus").rglob("*") if p.is_file()])
    for name in [
        "checks/engineering_v8.py",
        "checks/engineering_v8.js",
        "checks/engineering/ledger.py",
        "checks/green_review/engines.py",
        "tests/test_tenth.py",
    ]:
        paths.append(ROOT / name)
    return {p.relative_to(ROOT).as_posix(): text_hash(p) for p in sorted(set(paths))}


def protocol():
    return dict(
        protocol="integrated-v1",
        files=files(),
        call_cap=BUDGET,
        token_stop=TOKEN_STOP,
        per_stage=LIMIT,
        max_output=6144,
        seconds=SECONDS,
        tool_cap=TOOL_LIMIT,
        domain_probes=CAP,
        typescript=TYPESCRIPT,
        tickets={h: [t.binding() for t in steps(h)] for h in IDS},
        schedule=[s.describe() for s in schedule()],
        policies={k: asdict(v) for k, v in POLICIES.items()},
    )


def seal():
    check(not SEAL.exists() and not MAIN.exists() and not ARCHIVE.exists(), "already sealed")
    catalog()
    check(binary_hash(compiler()) == TYPESCRIPT, "wrong transpiler")
    contract = {**protocol(), **installations()}
    check(safe(contract), "unsafe metadata")
    write_json(SEAL, contract)
    print(len(contract["schedule"]), "trials", digest(contract))


def locked(live=False):
    contract = json.loads(SEAL.read_bytes())
    expected = protocol()
    if live:
        expected.update(installations())
        check(binary_hash(compiler()) == TYPESCRIPT, "wrong transpiler")
    for k, v in expected.items():
        check(digest(contract[k]) == digest(v), "drift " + k)
    return contract


def call_id(c):
    d = c["debit"]
    return f"{d['run']}-{d['stage']}-{d['turn']}"


def identity(stage, index, request):
    return (stage, index, request)


class Paired:
    def __init__(self, book):
        self.book = book
        self.block = None
        self.shared = {}
        self.paused = False
        self.use_shared = False

    def start(self, spec):
        if spec.block != self.block:
            self.block = spec.block
            self.shared = {}
        self.use_shared = spec.arm in POLICIES

    def absorb(self, row):
        if self.use_shared:
            for s in row["stages"]:
                for c in s["calls"]:
                    d = c["debit"]
                    if not c["shared"]:
                        self.shared[identity(d["stage"], d["turn"], d["request"])] = {
                            k: c[k] for k in ("debit", "reply", "us")
                        }

    def ask(self, run, stage, index, q):
        # Canonical request keys include the ordered serialized arguments and receipts.
        key = identity(stage, index, digest(q))
        if self.use_shared and key in self.shared:
            return {**self.shared[key], "shared": True}
        try:
            c = self.book.ask(run, stage, index, q)
        except ValueError as e:
            if str(e) == "no call allowance":
                self.paused = True
                return {"reply": {"error": "allowance"}}
            raise
        check(c["debit"]["request"] == digest(q) or not self.use_shared, "changed local request")
        if self.use_shared:
            self.shared[key] = c
        return {**c, "shared": False}


def live(limit, until):
    check(0 < limit <= BUDGET and not ARCHIVE.exists(), "campaign closed or invalid allowance")
    contract = locked(True)
    book = Book(MAIN, contract, limit)
    RECORDS.mkdir(exist_ok=True)
    source = Paired(book)
    plan = schedule()
    stalled = 0
    for i, spec in enumerate(plan, 1):
        if until and spec.block > until:
            break
        source.start(spec)
        path = RECORDS / (spec.key + ".json")
        if path.exists():
            row = load(path)
            check(
                row["contract"] == book.contract and row["trial"] == spec.describe(),
                "wrong existing record",
            )
            source.absorb(row)
            continue
        if book.sent >= limit or book.count >= BUDGET or book.tokens >= TOKEN_STOP:
            print("stopped before trial", flush=True)
            break
        before = book.count
        print(f"{i}/{len(plan)} {spec.key}", end=" ", flush=True)
        row = execute(spec, source, Runtime())
        if source.paused:
            print("paused on allowance, preserve debits", flush=True)
            break
        check(safe(row), "unsafe record")
        row["contract"] = book.contract
        save(path, row)
        errors = [s["error"] for s in row["stages"] if s["error"]]
        calls = sum(len(s["calls"]) for s in row["stages"])
        print(
            calls,
            "logical",
            book.count - before,
            "new",
            book.count,
            book.tokens,
            errors,
            flush=True,
        )
        fatal = set(errors) - {
            "call_cap",
            "tool_cap",
            "stop",
            "text",
            "parallel",
            "length",
            "held",
            "time",
            "not_submitted",
        }
        if fatal:
            stalled += 1
        elif before != book.count:
            stalled = 0
        if stalled >= 3:
            raise ValueError("three consecutive transport failures, check service")
    print("physical", book.count, "reported tokens", book.tokens, flush=True)


def dump(path, objects):
    with path.open("x", encoding="utf8", newline="\n") as out:
        for row in objects:
            out.write(encode({"data": row, "digest": digest(row)}) + "\n")


def read(path):
    for line in path.read_bytes().splitlines():
        obj = json.loads(line)
        check(obj["digest"] == digest(obj["data"]), "corrupt archive")
        yield obj["data"]


def archive():
    code = digest(locked())
    paid = {p.stem: load(p) for p in (MAIN / "calls").glob("*.reply")}
    check(paid.keys() == {p.stem for p in (MAIN / "calls").glob("*.debit")}, "unresolved debit")
    rows = []
    unique = {}
    patches = {}
    for spec in schedule():
        row = load(RECORDS / (spec.key + ".json"))
        check(
            row["trial"] == spec.describe() and row["contract"] == code and safe(row),
            "wrong archive input",
        )
        for stage, s in enumerate(row["stages"]):
            for j, c in enumerate(s["calls"]):
                key = call_id(c)
                raw = paid[key]
                check(raw["debit"] == load(MAIN / "calls" / (key + ".debit")), "bad debit")
                check(all(c[k] == raw[k] for k in raw), "mismatched call")
                if c["shared"]:
                    check(
                        key in unique
                        and key.startswith(f"b{spec.block:02}-")
                        and spec.arm in POLICIES,
                        "invalid shared call",
                    )
                else:
                    check(
                        key not in unique and key == f"{spec.key}-{stage}-{j}", "wrong physical id"
                    )
                    unique[key] = raw
                s["calls"][j] = dict(ref=key, at=c["at"], kept=c["kept"], shared=c["shared"])
        for name, src in row["delta"].items():
            patches[sha(src)] = src
            row["delta"][name] = sha(src)
        rows.append(row)
    check(
        paid.keys() == unique.keys() and len(list(RECORDS.glob("*.json"))) == len(rows), "orphans"
    )
    dump(PHYSICAL, unique.values())
    dump(PATCHES, [dict(sha=k, source=v) for k, v in patches.items()])
    dump(ARCHIVE, rows)
    print(
        len(rows),
        "trials",
        len(paid),
        "paid",
        len(patches),
        "distinct changed files",
        text_hash(ARCHIVE),
    )
