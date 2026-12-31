"""Recreate public decisions and files from paid answers. No native executable or model access."""
from __future__ import annotations
from concurrent.futures import ThreadPoolExecutor
import threading
from checks.engineering.ledger import check
from checks.tenth.design import execute, schedule, POLICIES
from discovery.record import digest
from integrated_agent.controller import Session
from integrated_agent.runtime import Runtime
from .account import records

LOCAL = threading.local()


class Answers:
    def __init__(self, record):
        self.row = record
        self.local = record["trial"]["arm"] in POLICIES
        self.count = 0

    def ask(self, key, stage, index, q):
        c = self.row["stages"][stage]["calls"][index]
        check(
            self.row["trial"]["key"] == key and c["debit"]["work"] == digest(q["input"]),
            "different model input " + key,
        )
        if self.local:
            check(digest(q) == c["debit"]["request"], "different question " + key)
        self.count += 1
        return {k: c[k] for k in ("debit", "reply", "us", "shared")}


class Offline(Session):
    def play(self, client):
        if client in POLICIES:
            return super().play(client)
        # Only the business history of a native client is reconstructed. Its system
        # preamble was intentionally discarded and the live transport is not faked.
        stage = self.source.row["stages"][self.space.stage]
        self.steps = stage["wire"]
        for i, c in enumerate(stage["calls"]):
            check(c["at"] == len(self.agent.history), "native chronology")
            op = self.ask("")
            if self.error:
                break
            if i < len(stage["actions"]):
                self.invoke(op)
        if stage["error"] in ("call_cap", "tool_cap") and not self.error:
            self.ask("")
        if not self.error and stage["error"] in (
            "client",
            "timeout",
            "time",
            "missing_tool",
            "missing_action",
            "missing_receipt",
            "missing_ticket",
            "invalid_exchange",
            "tool_mismatch",
        ):
            self.error = stage["error"]
        return self.record(stage["client"])


def normalize(row):
    return (
        {k: v for k, v in row.items() if k not in ("contract", "elapsed_us", "pair_us", "ref")}
        if isinstance(row, dict)
        else row
    )


def evidence(v):
    if isinstance(v, list):
        return [evidence(x) for x in v]
    if isinstance(v, dict):
        return {k: evidence(x) for k, x in normalize(v).items()}
    return v


def one(item):
    spec, row = item
    if not hasattr(LOCAL, "runtime"):
        LOCAL.runtime = Runtime()
    book = Answers(row)
    got = execute(spec, book, LOCAL.runtime, Offline)
    want = evidence(row)
    actual = evidence(got)
    if digest(want) != digest(actual):
        diffs = []

        def compare(a, b, path=""):
            if type(a) != type(b):
                diffs.append(path)
            elif isinstance(a, dict):
                for k in set(a) | set(b):
                    compare(a.get(k), b.get(k), path + "/" + str(k))
            elif isinstance(a, list):
                if len(a) != len(b):
                    diffs.append(path + "/length")
                for j, (x, y) in enumerate(zip(a, b)):
                    compare(x, y, path + "/" + str(j))
            elif a != b:
                diffs.append(path)

        compare(want, actual)
        raise ValueError((spec.key, diffs[:12]))
    return dict(
        key=spec.key,
        stages=len(row["stages"]),
        questions=book.count,
        tools=sum(len(s["actions"]) for s in row["stages"]),
        cells=sum(t["cells"] for s in row["stages"] for t in s["tests"]),
        writes=sum("exit" in r for r in row["io"]),
        evidence=digest(actual),
    )


def replay(workers=2):
    result = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for r in pool.map(one, zip(schedule(), records(), strict=True)):
            result.append(r)
            if len(result) % 28 == 0:
                print("replayed", len(result), flush=True)
    return {
        k: sum(r[k] for r in result) for k in ("questions", "tools", "stages", "cells", "writes")
    } | dict(paths=len(result), fingerprint=digest(result))
