"""Recompute paired outcomes and costs from itemized dispositions, not reported success."""

from __future__ import annotations

from collections import Counter, defaultdict
from typing import Iterable

from checks.engineering.ledger import check
from checks.responsibility.campaign import EXISTING, NEW, RETURN
from checks.responsibility.grading import costs, tally
from discovery.record import digest
from engineering.runner import Data
from responsibility.agent import ARMS

from .compatibility import strict

PANELS = (EXISTING, RETURN, NEW)
SYNTHETIC = ("fixed_first", "if_suspect")
POLICIES = (*ARMS, *SYNTHETIC)
LENSES = ("formal", "broader", "additional")
USAGE = tuple(costs([]))


def total(rows: Iterable[Data]) -> Data:
    sums = Counter()
    for r in rows:
        sums.update(r)
    return dict(sums)


def price(book: Data) -> Data:
    return {k: book[k] for k in USAGE}


def combine(failures: Data, level: str) -> set[str]:
    take = {"public", "fixed", "hidden"}
    if level != "formal":
        take.add("prior")
    if level == "additional":
        take.add("extra")
    return {suite + "." + k for suite in take for k in failures[suite]}


def outcome(before: set[str], after: set[str], alert: bool, action: str) -> Data:
    sent = action != "hold"
    changed = action in ("model", "revert")
    bad = bool(before)
    clean = sent and not after
    return {
        k: int(v)
        for k, v in dict(
            n=1,
            bad=bad,
            good=not bad,
            alert=alert,
            detected=bad and alert,
            false=not bad and alert,
            released=sent,
            held=not sent,
            held_good=not sent and not bad,
            changed=changed,
            changed_good=changed and not bad,
            new_failure=changed and bool(after - before),
            damaged=not bad and sent and bool(after),
            escape=sent and bool(after),
            clean=clean,
            fixed=clean and bad,
            lost=not bad and not clean,
            reverted=action == "revert",
            model_fix=action == "model",
        ).items()
    }


def choices(row: Data, grade: Data, raw: Data) -> Data:
    # Two offline compositions. They are not new model draws or measured time estimates.
    def policy(arm):
        info = row["arms"][arm]
        return {
            "arm": arm,
            "alert": info["alert"],
            "action": info["outcome"],
            "price": price(raw[arm]),
        }

    policies = {a: policy(a) for a in ARMS}
    lead = policies["fixed"]
    cascade = policy("fixed" if lead["alert"] else "discover")
    if not lead["alert"]:
        check(not grade["initial"]["fixed"], "fixed screen failed")
        if grade["discover"]["fixed"]:
            cascade.update(arm="initial", action="hold", alert=True)
        cascade["price"] = total([cascade["price"], lead["price"]])
    policies["fixed_first"] = cascade

    first = row["arms"]["discover"]["investigations"][0]
    if first["recommend"] == "repair":
        guard = policy("discover")
    else:
        guard = policy("public")
        guard["price"] = costs([c for c in row["calls"] if c["purpose"] == "design"])
        check(guard["price"]["requests"] == 1, "missing design")
    policies["if_suspect"] = guard
    return policies


def describe(row: Data, grade: Data, compat: Data, extensions: Data) -> Data:
    key = row["trial"]["key"]
    check(grade["key"] == key and grade["receipt"] == digest(row), "mismatched receipt")
    checks = {}
    for a in ("initial", *ARMS):
        g = grade[a]
        rev = compat["references"][key][a]
        check(g["revision"] == rev, "different delivery")
        old = compat["versions"][rev]["suites"]
        cases = {f"{name}.{i}" for name, s in old.items() for i in s["failed"]}
        new = extensions["extra"][rev] if row["trial"]["panel"] != RETURN else {}
        checks[a] = {
            **{s: set(g[s]) for s in ("public", "fixed", "hidden")},
            "prior": cases,
            "extra": set(new),
        }

    raw = {a: tally(row, grade, a) for a in ARMS}
    policies = choices(row, grade, raw)
    results = {}
    for level in LENSES:
        before = combine(checks["initial"], level)
        arms = {}
        for arm, k in policies.items():
            after = combine(checks[k["arm"]], level)
            scores = outcome(before, after, k["alert"], k["action"])
            if arm in ARMS:
                if level == "formal":
                    check(
                        all(raw[arm][s] == v for s, v in scores.items()),
                        "different score " + key + " " + arm,
                    )
                arms[arm] = {**raw[arm], **scores}
            else:
                arms[arm] = {**k["price"], **scores}
        results[level] = arms
    result = {**row["trial"], "start_revision": row["initial"]}
    return {
        **result,
        "strict": strict(result, compat),
        "scores": results,
        "checks": checks,
        "policies": policies,
        "row": row,
        "grade": grade,
    }


def cases(rows: list[Data], grades: Data, compat: Data, extensions: Data) -> list[Data]:
    out = []
    for row, g in zip(rows, grades["blocks"], strict=True):
        if row["arms"]:
            out.append(describe(row, g, compat, extensions))
        else:
            check(
                row["trial"]["panel"] == NEW
                and g["excluded"] == row["not_admitted"]
                and g["receipt"] == digest(row),
                "lost sample",
            )
    return out


def select(data: list[Data], panel: str, level: str) -> list[Data]:
    check(panel in PANELS and level in LENSES, "bad selection")
    return [
        {**x, "arms": x["scores"][level]}
        for x in data
        if x["panel"] == panel and (level == "formal" or x["strict"])
    ]


def paid(rows: list[Data]) -> Data:
    calls = [c for r in rows for c in r["calls"]]
    paths = defaultdict(list)
    for c in calls:
        paths[c["arm"] + "." + c["purpose"]].append(c)

    def measure(seq):
        status = Counter(
            c["reply"].get("error", "ok" if "plan" in c["reply"] else "end") for c in seq
        )
        return {**costs(seq), "status": dict(status)}

    samples = [r for r in rows if r["trial"]["panel"] == NEW]
    admitted = [r for r in samples if r["arms"]]
    screening = {
        "draws": len(samples),
        "green": len(admitted),
        "different": len(set(r["initial"] for r in admitted)),
        "rejected": dict(Counter(r["not_admitted"] for r in samples if not r["arms"])),
        "initial_us": sum(r["times"]["initial"] for r in samples),
    }
    return {
        "total": measure(calls),
        "by_purpose": {k: measure(v) for k, v in paths.items()},
        "screening": screening,
        "task_us": sum(sum(r["times"].values()) for r in rows),
    }


def reconcile(data: list[Data], account: Data) -> None:
    # Reading includes the already-counted design request. Remove that one copy.
    logical = total(price(x["scores"]["formal"][a]) for x in data for a in ARMS)
    shared = account["by_purpose"].get("discover.design", costs([]))
    generation = account["by_purpose"].get("initial.generate", costs([]))
    for k in USAGE:
        check(
            logical.get(k, 0) - shared[k] + generation[k] == account["total"][k], "usage drift " + k
        )
    check(shared["requests"] == len(data), "missing treatment")
