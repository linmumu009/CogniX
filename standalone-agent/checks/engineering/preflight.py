"""Exercise the full native transport on fixed known patches. Offline, excluded from scoring."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from difflib import SequenceMatcher
import json

from engineering.bridge import safe
from engineering.runner import Data, failures, run_tests
from engineering.stage import CLIENTS
from engineering.workspace import patch
from .design import Trial, execute, schedule, scopes
from .origins import snapshot
from .witness import witness


def edits(old: dict[str, str], new: dict[str, str]) -> list[Data]:
    batch = []
    for i, (name, src) in enumerate(old.items(), 1):
        left = src.splitlines()
        right = new[name].splitlines()
        for tag, a, b, c, d in SequenceMatcher(None, left, right, autojunk=False).get_opcodes():
            if tag != "equal":
                batch.append(
                    {
                        "file": i,
                        "from": a + 1,
                        "to": b,
                        "text": "\n".join(right[c:d]) + "\n" if d > c else "",
                    }
                )
    if patch(old, batch) != new:
        raise ValueError("lossy reference")
    return batch


class Reference:
    def __init__(self, spec: Trial):
        self.spec = spec

    def ask(self, run: str, stage: int, index: int, q: Data) -> Data:
        if not safe(q):
            raise ValueError("unsafe input")
        name = self.spec.name
        prev = json.loads(q["input"][-1]["output"]) if len(q["input"]) > 1 else {}
        op = prev.get("next")
        if not self.spec.inline and not prev:
            op = "read"
        if op:
            return {"reply": {"plan": {"op": op}}}
        old = snapshot(name) if not stage else witness(name, stage - 1)
        command = {"op": "apply", "edits": edits(old, witness(name, stage))}
        return {"reply": {"plan": command}}


def transport(spec: Trial) -> str:
    record = execute(spec, Reference(spec))
    if len(record["stages"]) != len(scopes(spec.name)) or any(
        s["error"] or not s["submitted"] for s in record["stages"]
    ):
        results = [
            (s["client"], s["wire"], s["error"], [e["details"] for e in s["events"]])
            for s in record["stages"]
        ]
        return f"{spec.key} {results}"
    return ""


def validate() -> Data:
    stages = visible = hidden = 0
    for name in sorted({t.name for t in schedule()}):
        old = snapshot(name)
        for i, t in enumerate(scopes(name)):
            new = witness(name, i)
            if not failures(run_tests(old, t.exposed())):
                raise ValueError("unchanged would pass")
            after = patch(old, edits(old, new))
            bad = failures(run_tests(after, {**t.exposed(), **t.private}))
            if bad:
                raise ValueError((name, i, bad))
            stages += 1
            visible += len(t.exposed())
            hidden += len(t.private)
            old = after
    return dict(stages=stages, visible=visible, hidden=hidden)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--native", action="store_true")
    p.add_argument("--name", nargs="*")
    p.add_argument("--client", nargs="*", choices=CLIENTS)
    args = p.parse_args()
    print(validate(), flush=True)
    jobs = [
        t
        for t in schedule()
        if not t.repeat
        and (args.native or t.arm in ("independent", "plain"))
        and (not args.name or t.name in args.name)
        and (not args.client or t.arm in args.client)
    ]
    if not jobs:
        p.error("no matching trials")
    failed = 0
    with ThreadPoolExecutor(max_workers=3) as pool:
        for i, error in enumerate(pool.map(transport, jobs), 1):
            if error:
                print("FAILED", error, flush=True)
                failed += 1
            if i % 10 == 0 or i == len(jobs):
                print(i, "of", len(jobs), "failed", failed, flush=True)
    if failed:
        raise ValueError("preflight failed")


if __name__ == "__main__":
    main()
