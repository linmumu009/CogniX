"""Evaluate claims in disposable VMs. A changed result alone is not a regression."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import json
import re
import subprocess
from typing import Callable

from discovery.record import digest, encode
from engineering.runner import NODE, ROOT, Data, minimal_env, run_tests
from engineering.workspace import revision

HERE = Path(__file__).resolve().parent
Files = dict[str, str]
Check = Callable[[Files, Files], Files]


@dataclass(frozen=True)
class Change:
    """Only this public slice may reach the reviewer or the repairer."""

    request: str
    base: Files
    current: Files
    public: Files
    context: str = ""

    def replace(self, files: Files) -> Change:
        if list(files) != list(self.base):
            raise ValueError("scope changed")
        return Change(self.request, self.base, files, self.public, self.context)

    def binding(self) -> str:
        return digest(
            [
                self.request,
                revision(self.base),
                revision(self.current),
                list(self.public.items()),
                self.context,
            ]
        )


def clean(s: str) -> str:
    return " ".join(s.split())


def valid(change: Change, item: Data) -> str:
    if not isinstance(item, dict) or set(item) != {"duty", "anchor", "kind", "body"}:
        return "shape"
    for k, lo, hi in (("duty", 8, 480), ("anchor", 6, 320), ("body", 16, 3100)):
        if not isinstance(item[k], str) or not lo <= len(item[k].strip()) <= hi:
            return "invalid_" + k
    if item["kind"] not in ("legacy", "contract"):
        return "kind"
    refs = [change.request, change.context]
    if item["kind"] == "legacy":
        refs.extend(change.base.values())
    if not any(clean(item["anchor"]) in clean(r) for r in refs):
        return "no_anchor"
    # These are evidence quality filters. The separate VM, not regexes, is the trust boundary.
    text = item["body"]
    if not re.search(r"\bstress\b", text) or not re.search(r"\breturn\b", text):
        return "no_contrast"
    names = re.findall(r"""\bload\s*\(\s*["'](?:\./)?([^"']+)["']\s*\)""", text)
    if not names or not set(names).issubset(change.current):
        return "no_scoped_call"
    if re.search(
        r"\b(?:eval|Function|require|process|performance|Date|fetch|import|globalThis|Reflect|__proto__)\b|\.toString\s*\(|Math\.random",
        text,
    ):
        return "introspection"
    return ""


def program(body: str, stress: bool) -> str:
    return (
        "const capture=async(stress)=>{\n" + body + "\n};\n"
        "const observation=await capture(" + encode(stress) + ");\n"
        "return JSON.stringify(observation,(_k,v)=>{if(typeof v==='number'&&!Number.isFinite(v))throw Error();return v;});"
    )


def cells(change: Change, item: Data) -> list[tuple[int, str]]:
    # Order is base control, current control, base challenge, current challenge.
    return [(rev, program(item["body"], stress)) for stress in (False, True) for rev in (0, 1)]


def worker(change: Change, jobs: list[tuple[int, str]]) -> list[Data]:
    if not jobs:
        return []
    if len(jobs) > 24:
        raise ValueError("experiment budget")
    payload = encode({"revisions": [change.base, change.current], "jobs": jobs})
    try:
        proc = subprocess.run(
            [
                NODE,
                "--permission",
                "--allow-fs-read=" + str(ROOT),
                "--allow-fs-read=" + str(HERE),
                str(HERE / "observe.cjs"),
            ],
            cwd=HERE,
            env=minimal_env(),
            input=payload.encode(),
            capture_output=True,
            timeout=6 + 2 * len(jobs),
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired:
        return [{"error": "limit"} for _ in jobs]
    if proc.returncode or len(proc.stdout) > 180000:
        raise RuntimeError("isolated observation engine failed")
    try:
        rows = json.loads(proc.stdout)
        for obs in rows:
            if not isinstance(obs, dict) or set(obs) not in ({"value"}, {"error"}):
                raise ValueError("missing observation")
            if "error" in obs and obs["error"] not in (
                "observation",
                "limit",
                "unfinished",
                "exception",
            ):
                raise ValueError("unexpected status")
            if len(encode(obs)) > 4200:
                obs.clear()
                obs["error"] = "observation"
            digest(obs)
        if len(rows) != len(jobs):
            raise ValueError("missing receipt")
        return rows
    except (RecursionError, ValueError):
        return [{"error": "observation"} for _ in jobs]


def verdict(kind: str, cells: list[Data]) -> str:
    if len(cells) != 4 or any("value" not in obs for obs in cells):
        return "invalid"
    a, b, c, d = [x["value"] for x in cells]
    if kind == "contract":
        if any(type(v) is not bool for v in (a, b, c, d)):
            return "invalid"
        # A new promise can be broken by both revisions. Do not infer its
        # desired behaviour from the pre-change implementation.
        if not b:
            return "control_failed"
        return "clear" if d else "different"
    if kind != "legacy":
        return "invalid"
    if digest(a) != digest(b):
        return "control_failed"
    return "clear" if digest(c) == digest(d) else "different"


class Lab:
    def __init__(self, tests: Check = run_tests, observe=worker):
        self.tests = tests
        self.observe = observe
        self.cost = {"checks": 0, "cells": 0}

    def check(self, files: Files, tests: Files) -> Files:
        self.cost["checks"] += len(tests)
        return self.tests(files, tests)

    def rows(self, change: Change, probes: list[Data]) -> list[list[Data]]:
        jobs = [job for p in probes for job in cells(change, p)]
        self.cost["cells"] += len(jobs)
        answer = self.observe(change, jobs)
        if len(answer) != len(jobs):
            raise ValueError("incomplete experiment")
        return [answer[i : i + 4] for i in range(0, len(answer), 4)]

    def study(self, change: Change, probes: list[Data]) -> list[Data]:
        report = []
        if len(probes) > 3:
            raise ValueError("proposal limit")
        seen = set()
        accepted = []
        for i, item in enumerate(probes):
            err = valid(change, item)
            if not err:
                key = digest(clean(item["body"]))
                if key in seen:
                    err = "duplicate"
                seen.add(key)
            report.append(
                {"slot": i, "status": err, "binding": change.binding(), "probe": digest(item)}
            )
            if not err:
                accepted.append(i)
        observations = self.rows(change, [probes[i] for i in accepted])
        repeat = []
        for i, obs in zip(accepted, observations, strict=True):
            state = verdict(probes[i]["kind"], obs)
            report[i].update(status=state, observations=obs)
            if state == "different":
                repeat.append(i)
        # Never turn a lone exception, a control failure or a flaky run into a veto.
        for i, obs in zip(repeat, self.rows(change, [probes[i] for i in repeat]), strict=True):
            row = report[i]
            row.update(
                repeated=obs,
                status="witness" if digest(obs) == digest(row["observations"]) else "unstable",
            )
        return report
