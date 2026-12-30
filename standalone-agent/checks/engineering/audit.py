"""Rebuild every work copy, run the fixed tests, and account for each paid proposal."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from decision_agent.model import parse_json
from discovery.record import digest
from engineering.agent import Agent
from engineering.bridge import question, safe
from engineering.runner import Data, run_tests, failures
from engineering.workspace import Workspace, TOOL_LIMIT, revision, patch
from .design import Trial, begin, scopes, schedule, RECEIPTS, CALL_CAP, TOKEN_STOP
from .ledger import check, locked
from .origins import snapshot


def records() -> list[Data]:
    rows = []
    for line in RECEIPTS.read_text("utf8").splitlines():
        info = parse_json(line)
        row = info["data"]
        check(info["digest"] == digest(row) and safe(row), "changed or unsafe record")
        rows.append(row)
    return rows


def basic(status: str, seen: bool, left: int) -> str:
    """A small, fixed policy on exactly the same states. No search over hypotheses."""
    if left < 1 or (status == "unknown" and left < 2):
        return "stop"
    return {
        "unknown": "status",
        "written": "verify",
        "absent": "retry",
        "needs_full_verification": "verify",
        "submitted": "close",
    }.get(status, "model" if seen else "read")


def cost(calls: list[Data]) -> Data:
    return {
        "requests": len(calls),
        "request_us": sum(r["us"] for r in calls),
        "unmetered": sum("total_tokens" not in r["reply"] for r in calls),
        "system_chars": sum(r["debit"]["chars"] for r in calls),
        **{
            k: sum(r["reply"].get(k, 0) for r in calls)
            for k in ("input_tokens", "output_tokens", "total_tokens", "ms")
        },
    }


def validate_call(
    spec: Trial, contract: str, stage: int, index: int, call: Data, inputs: Data
) -> None:
    d = call["debit"]
    check(
        (d["contract"], d["run"], d["stage"], d["turn"]) == (contract, spec.key, stage, index),
        "wrong debit",
    )
    check(d["work"] == digest(inputs["input"]), "different task or evidence")
    for key in ("context", "request"):
        check(re.fullmatch("[0-9a-f]{64}", d[key]), "bad digest")
    if spec.arm in ("independent", "plain"):
        check(
            d["context"] == digest("") and not d["chars"] and d["request"] == digest(inputs),
            "unexpected extra context",
        )
    else:
        check(0 < d["chars"] <= 54000 and d["context"] != digest(""), "missing native context")
    r = call["reply"]
    check(len({"plan", "error", "end"}.intersection(r)) == 1, "not one model disposition")
    check(
        set(r) <= {"plan", "error", "end", "ms", "total_tokens", "input_tokens", "output_tokens"},
        "unrecognized receipt",
    )
    for k in ("total_tokens", "input_tokens", "output_tokens", "ms"):
        if k in r:
            check(type(r[k]) is int and r[k] >= 0, "invalid usage")
    check(call["us"] > 0, "missing latency")


def no_time(event: Data) -> Data:
    return {k: v for k, v in event.items() if k != "us"}


def assess_stage(work: Workspace, spec: Trial, contract: str, index: int, s: Data) -> Data:
    task = scopes(spec.name)[index]
    prompt = begin(work, spec, index, task)
    check(
        (s["stage"], s["prompt"], s["before"]) == (index, digest(prompt), work.original),
        "wrong starting copy or ticket",
    )
    events: list[Data] = s["events"]
    calls: list[Data] = s["calls"]
    independent = spec.arm == "independent"
    native = spec.arm not in ("independent", "plain")
    check(s["elapsed_us"] > 0 and len(events) <= TOOL_LIMIT and len(calls) <= spec.calls, "budget")
    paid = {c["at"]: c for c in calls}
    check(
        list(paid) == sorted(paid)
        and len(paid) == len(calls)
        and all(type(k) is int and 0 <= k <= len(events) for k in paid),
        "unordered calls",
    )
    if not native:
        check(s["client"] is None and not s["wire"], "unexpected wire")
    if not s["error"]:
        check(s["submitted"] and len(events) not in paid, "unconsumed answer on success")
        if native:
            check(
                s["client"] == {"exit": 0, "ack": True, "errors": []}
                and s["wire"] == ["model", "tool"] * len(calls) + ["model"],
                "missing transport confirmation",
            )
    else:
        check(
            not s["submitted"]
            or s["error"]
            in (
                "time",
                "timeout",
                "client",
                "missing_ticket",
                "missing_receipt",
                "missing_tool",
                "invalid_exchange",
            ),
            "false failure",
        )
    agent = Agent(spec.inline)
    local = []
    fixed_disagreements = 0
    first: dict[str, str] | None = None
    recover = 0
    action_calls = []
    # There can be one last charged response without a matching tool command.
    for n in range(len(events) + 1):
        c = paid.get(n)
        event = events[n] if n < len(events) else None
        if c is None and event is None and (not independent or len(s["decisions"]) == n):
            break
        if independent:
            left = TOOL_LIMIT - n
            fixed = basic(agent.status, agent.seen, left)
            choice = agent.next(left)
            fixed_disagreements += fixed != choice
        else:
            choice = "model"
        if c is not None:
            check(choice == "model", "paid for a local decision")
            validate_call(
                spec, contract, index, list(paid).index(n), c, question(prompt, agent.history, "")
            )
            action_calls.append(c["reply"].get("plan", {}).get("op", "error"))
            if agent.status in ("unknown", "absent", "written"):
                recover += 1
        if event is None:
            if not c:
                check(s["error"] in ("tool_cap", "call_cap", "time"), "missing response")
            break
        p = event["plan"]
        if c:
            check(digest(c["reply"].get("plan")) == digest(p), "tool differs from model")
        else:
            check(
                independent and choice not in ("model", "stop") and p == {"op": choice},
                "unsourced command",
            )
            local.append(choice)
        if first is None and p.get("op") in ("apply", "edit"):
            try:
                first = patch(work.files(), p.get("edits"))
            except ValueError:
                first = {}
        result = work.use(p)
        check(
            event["us"] >= 0 and digest(no_time(event)) == digest(no_time(work.events[-1])),
            "cannot reproduce tool receipt",
        )
        agent.receive(p, result)
    check(agent.choices == s["decisions"], "different decisions")
    if s["error"] == "call_cap":
        check(len(calls) == spec.calls, "early call cap")
    files = work.files()
    check(work.ready == s["submitted"] and revision(files) == s["after"], "changed output")
    public = failures(run_tests(files, task.exposed()))
    private = failures(run_tests(files, task.private))
    check(not work.ready or not public, "green receipt did not reproduce")
    if first == files:
        early = not public and not private
    elif first:
        early = not failures(run_tests(first, {**task.exposed(), **task.private}))
    else:
        early = False
    success = bool(work.ready and not private and not s["error"])
    verified = bool(work.ready and not private)
    extra = sum(e["status"] == "rejected" for e in events)
    return {
        "stage": index,
        "pass": success,
        "verified": verified,
        "public": work.ready,
        "public_bad": public,
        "hidden_bad": private,
        "first": early,
        "attempted": first is not None,
        "rejected": extra,
        "elapsed_us": s["elapsed_us"],
        "tool_us": sum(e["us"] for e in events),
        "commands": len(events),
        "local": local,
        "paid": action_calls,
        "statuses": [e["status"] for e in events],
        "recovery_requests": recover,
        "rule_disagreements": fixed_disagreements,
        "error": s["error"],
        **cost(calls),
    }


def score(spec: Trial, row: Data, contract: str) -> Data:
    check(row["trial"] == spec.describe() and row["contract"] == contract, "changed trial")
    check(1 <= len(row["stages"]) <= len(scopes(spec.name)), "number of stages")
    with TemporaryDirectory(prefix="verify-") as folder:
        work = Workspace(Path(folder), snapshot(spec.name), spec.cut)
        parts: list[Data] = []
        for index, s in enumerate(row["stages"]):
            check(not parts or (parts[-1]["public"] and not parts[-1]["error"]), "bad handoff")
            parts.append(assess_stage(work, spec, contract, index, s))
        check(work.blocked_rewrites == row["blocked_rewrites"], "different duplicate risk")
    all_stages = len(parts) == len(scopes(spec.name))
    check(all_stages or parts[-1]["error"], "missing follow-up")
    reason = "pass"
    for stage in parts:
        if not stage["pass"]:
            reason = stage["error"] or ("hidden" if stage["public"] else "not_submitted")
            break
    row_result = {
        **spec.describe(),
        "parts": parts,
        "reason": reason,
        "pass": all_stages and reason == "pass",
        "verified": all_stages and all(p["verified"] for p in parts),
        "final": all_stages and parts[-1]["verified"],
        "public": all_stages and all(p["public"] for p in parts),
        "first": all_stages and all(p["first"] for p in parts),
        "attempted": all_stages and all(p["attempted"] for p in parts),
        "blocked_rewrites": row["blocked_rewrites"],
        "local": sum(len(p["local"]) for p in parts),
        "paid_reads": sum(p["paid"].count("read") for p in parts),
        "unseen_failure": sum(bool(p["public"] and p["hidden_bad"]) for p in parts),
        "changed": sum(p["statuses"].count("unknown") for p in parts),
    }
    for name in (
        "elapsed_us",
        "requests",
        "request_us",
        "tool_us",
        "commands",
        "recovery_requests",
        "unmetered",
        "total_tokens",
        "input_tokens",
        "output_tokens",
        "ms",
        "system_chars",
        "rule_disagreements",
        "rejected",
    ):
        row_result[name] = sum(p[name] for p in parts)
    return row_result


def audit(rows: list[Data], workers: int = 3) -> list[Data]:
    contract = digest(locked())
    jobs = schedule()
    check(len(rows) == len(jobs), "incomplete schedule")
    count = tokens = 0
    for r in rows:
        for s in r["stages"]:
            for c in s["calls"]:
                check(tokens < TOKEN_STOP and count < CALL_CAP, "global budget")
                tokens += c["reply"].get("total_tokens", 0)
                count += 1
    with ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(
            pool.map(lambda pair: score(pair[0], pair[1], contract), zip(jobs, rows, strict=True))
        )
    check(sum(j["requests"] for j in results) == count, "different request count")
    check(sum(j["total_tokens"] for j in results) == tokens, "different usage")
    return results
