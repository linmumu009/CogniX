"""Recover every observed final-scope candidate, independently of submission or success."""
from __future__ import annotations
from functools import lru_cache
import json
from checks.engineering.ledger import check
from checks.tenth.judge import score
from checks.tenth.tickets import steps
from checks.tenth.sources import tree
from discovery.record import digest
from engineering.workspace import revision, patch
from integrated_agent.runtime import Runtime
from .account import HERE, records, publish

SCORES = HERE / "grades.json"


def moments(row):
    h = row["trial"]["h"]
    files = tree(h)
    initial = revision(files)
    tasks = steps(h)
    pending = None
    for j, s in enumerate(row["stages"]):
        check(s["base"] == revision(files), "wrong stage copy")
        k = 0
        for i, event in enumerate(s["actions"]):
            plan = event["plan"]
            op = plan.get("op")
            status = event["status"]
            if status != "rejected":
                if op == "apply":
                    check(pending is None, "overlapping intent")
                    submitted = patch(files, plan["edits"])
                    if status == "unknown":
                        pending = submitted
                    else:
                        files = submitted
                if op == "retry" or op == "status" and status == "written":
                    check(pending is not None, "no intent")
                    files, pending = pending, None
            version = revision(files)
            check(version == event["version"], "bad action history")
            if status not in ("submitted", "failed"):
                continue
            evidence = s["tests"][k]
            check(
                digest([tasks[j].binding(), initial, version]) == evidence["binding"],
                "foreign evidence",
            )
            green = bool(evidence["mandatory"]) and all(a["ok"] for a in evidence["mandatory"])
            check(not (status == "submitted" and not green), "skipped required test")
            yield dict(
                trial=row["trial"]["key"],
                h=h,
                stage=j,
                final=(j == len(tasks) - 1),
                action=i,
                test=k,
                version=version,
                files=files,
                green=green,
                status=status,
                evidence=evidence,
            )
            k += 1
        check(len(s["tests"]) == k and s["version"] == revision(files), "missing validations")
    check(bool(pending) == row["pending"], "wrong intent status")
    if not row["pending"]:
        check(files == tree(h) | row["delta"], "unknown final version")


def key(h, files):
    return h + "-" + revision(files)


def final_copy(row):
    h = row["trial"]["h"]
    return h, tree(h) | row["delta"]


def portfolio():
    corpus = {}
    for row in records():
        h, f = final_copy(row)
        corpus[key(h, f)] = (h, f)
        for event in moments(row):
            if event["final"]:
                corpus[key(h, event["files"])] = (h, event["files"])
    return corpus


def evaluate(v8, create=False):
    rt = Runtime()
    src = portfolio()
    data = {}
    for i, (name, (h, files)) in enumerate(sorted(src.items()), 1):
        quick = score(rt, h, files)
        chrome = score(rt, h, files, v8)
        data[name] = dict(quickjs=quick, v8=chrome, ok=quick["ok"] and chrome["ok"])
        if i % 25 == 0:
            print("graded", i, "/", len(src), flush=True)
    publish(SCORES, data, create)
    return data


@lru_cache(maxsize=1)
def grades():
    data = json.loads(SCORES.read_bytes())
    check(data.keys() == portfolio().keys(), "wrong scored set")
    for v in data.values():
        check(all(not v[k]["bad"] for k in ("quickjs", "v8")) == v["ok"], "invalid combined grade")
    return data


def grade(row):
    h, files = final_copy(row)
    return grades()[key(h, files)]


def failures(g):
    return sorted(set(g["quickjs"]["bad"]) | set(g["v8"]["bad"]))


def outcome(row):
    h = row["trial"]["h"]
    last = row["stages"][-1]
    settled = not row["pending"] and len(row["stages"]) == len(steps(h))
    delivered = settled and last["ready"] and not last["error"]
    g = grade(row)
    ok = bool(delivered and g["ok"])
    bad = failures(g)
    return dict(
        ok=ok,
        delivered=bool(delivered),
        escaped=bool(delivered and not ok),
        all_stages=ok and all(not s["error"] and s["ready"] for s in row["stages"]),
        good_copy=g["ok"],
        unsubmitted=bool(g["ok"] and not delivered),
        upstream=bool(
            delivered and not any(k.startswith("upstream/") or k == "syntax" for k in bad)
        ),
        reserve=bool(
            delivered and not any(k.startswith("reserved/") or k == "syntax" for k in bad)
        ),
        first_error=next((s["error"] for s in row["stages"] if s["error"]), ""),
        bad=bad,
    )
