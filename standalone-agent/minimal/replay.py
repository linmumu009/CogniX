"""Recorded outputs as a model port. Fresh isolated public checks. Score only after execution."""
from __future__ import annotations
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import json
from tempfile import TemporaryDirectory

from crossover.__main__ import BATCH, PUBLIC, locked
from crossover.judge import inspect
from crossover.judge.portability import run as portable
from crossover.protocol import EXTRA, request, valid
from .core import Budget, Ticket, encode, observe, stamp
from .loop import Reply, Unobserved, run
from .store import Copy

HERE = Path(__file__).parent
# Canonical receipt bundle from commit 1ede8ea. The same prompt may occur on several paths.
ARCHIVE = "8416abe6d557938eb225f1c707399bd86fab0b8e2a37e1a9e7af2029053ae8b7"


def check(ok, message):
    if not ok:
        raise ValueError(message)


def read(path):
    return json.loads(path.read_bytes())


def measure(t, files, ops):
    """Only the original isolated guests process historical candidates. No expected output sent."""
    tests = [dict(zip(("entry", "input"), json.loads(op), strict=True)) for op in ops]
    if t.runner == "strict":
        cells = inspect(files, tests)
    elif t.runner == "relative-js":
        cells = portable(files, tests, True)
    else:
        raise ValueError("unknown instrument")
    facts = []
    for op, cell in zip(ops, cells, strict=True):
        got = cell.get("value")
        known = not cell.get("error") and isinstance(got, dict) and set(got) == {"value"}
        facts.append(observe(t, files, op, encode(got["value"]) if known else None))
    return facts


def act(trial, public, path, runner):
    uid, arm = trial["id"], trial["arm"]
    calls = path["calls"]
    check(uid == path["id"], "wrong trial")
    files = public["files"]
    checks = tuple(
        (encode([r["entry"], r["input"]]), encode(r["output"])) for r in public["examples"]
    )
    t = Ticket(
        uid,
        1,
        stamp(files),
        public["goal"],
        runner,
        checks,
        frozenset({"model", "verify", "publish"}),
        note_limit=900,
    )
    used = 0

    def ask(frame):
        nonlocal used
        # A new prompt, a feedback turn, or a different draft has no recorded answer.
        if (
            used == len(calls)
            or frame.feedback
            or frame.files != files
            or frame.goal != public["goal"]
            or frame.checks != checks
        ):
            raise Unobserved()
        q = request(public, arm, frame.note)
        check(
            q["name"] == ("prepare" if frame.action == "prepare" else "deliver")
            and q["limit"] == frame.output_cap
            and stamp(q) == calls[used]["request"],
            "different request",
        )
        response = calls[used]["reply"]
        check(response.get("reported") == trial["model"], "unconfirmed model identity")
        used += 1
        error = valid(response, q, public)
        if error and error != "note_length":
            return Reply("error", text=error)
        data = response["data"]
        if frame.action == "prepare":
            return Reply("note", text=data["note"])
        if data["action"] == "defer":
            return Reply("defer")
        return Reply("submit", {p: data[p[:-3]] for p in files})

    with TemporaryDirectory() as tmp:
        db = Copy.start(Path(tmp) / "copy.db", t, files)
        # In this exercise old preparation is attempted but is NOT a user requirement.
        result = run(
            db,
            ask,
            measure,
            Budget(2, 8192) if arm in EXTRA else Budget(1, 6144),
            prefer=arm in EXTRA,
        )
        final, current, _ = db.read()
        applied = result.last.action == "done"
        check(used == len(calls), "did not reproduce the recorded prefix")
        check(final.epoch == 1 + int(applied) and (applied or current == files), "unexpected write")
        return dict(
            id=uid,
            calls=used,
            action=result.last.action,
            reason=result.last.reason,
            actual=stamp(current) if applied else None,
            tests=sum(len(s.details) for s in result.log if s.action == "measure"),
        )


def replay():
    seal = locked()
    archive = read(BATCH / "records.json")
    public = read(PUBLIC)
    check(stamp(archive) == ARCHIVE and archive["seal"] == stamp(seal), "archive binding")
    jobs = [
        (t, public[t["task"]], r, engine)
        for engine in ("strict", "relative-js")
        for t, r in zip(seal["rows"], archive["records"], strict=True)
    ]
    with ThreadPoolExecutor(4) as pool:
        rows = list(pool.map(lambda args: act(*args), jobs))

    # No hidden-test result or reference implementation is consulted by the loop.
    scores = {r["id"]: r for r in read(BATCH / "scored.json")}
    extra = {r["id"]: r for r in read(BATCH / "compatible-extra.json")}
    out = {}
    size = len(seal["rows"])
    for i, engine in enumerate(("strict", "relative-js")):
        block = rows[i * size : (i + 1) * size]
        counts = Counter()
        for decision in block:
            uid = decision["id"]
            prior = scores[uid]
            applied = decision["action"] == "done"
            authorized = (
                prior["submitted"] if i == 0 else extra.get(uid, {}).get("compatible", False)
            )
            check(applied == authorized, "unexpected publication outcome")
            if applied:
                check(
                    extra[uid]["combined"]
                    and decision["actual"] == extra[uid]["version"] == prior["version"],
                    "actual version or hidden regression",
                )
            if decision["action"] == "unobserved":
                check(
                    prior["arm"] in EXTRA
                    and prior["calls"] == 1
                    and prior["error"] in ("length", "note_length"),
                    "wrong replay boundary",
                )
            counts[decision["action"]] += 1
        n = sum(r["calls"] for r in block)
        check(n == archive["debited"], "receipt count")
        out[engine] = dict(
            paths=len(block),
            reused=n,
            public_tests=sum(r["tests"] for r in block),
            counts=dict(counts),
            trace_digest=stamp(block),
            exceptions=[r for r in block if r["action"] != "done"],
        )
    return out


if __name__ == "__main__":
    result = replay()
    check(result == read(HERE / "replayed.json"), "replay changed")
    for k, v in result.items():
        print(k, v["paths"], v["counts"], v["public_tests"])
