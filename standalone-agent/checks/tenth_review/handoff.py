"""Post-hoc test: give everyone the same deterministic settlement after a writer exit.
No model is asked what it would have done. Original deliveries and counts are immutable.
"""
from __future__ import annotations
from argparse import ArgumentParser
from collections import Counter
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from checks.engineering.ledger import check
from checks.tenth.design import schedule
from checks.tenth.judge import score
from checks.tenth.sources import tree
from checks.tenth.tickets import steps
from engineering.agent import decide
from engineering.workspace import TOOL_LIMIT
from integrated_agent.runtime import Runtime
from integrated_agent.storage import Copy
from integrated_agent.work import Workspace
from .account import HERE, records, cost, publish
from .grading import key, grades
from .paired import NAMES

FILE = HERE / "handoff.json"
MOVES = {"unknown": "status", "absent": "retry", "partial": "retry", "written": "verify"}


def move(state, left):
    op = MOVES[state]
    return op if left >= (2 if op == "status" else 1) else "stop"


def equivalence():
    comparisons = []
    for state in MOVES:
        for left in range(TOOL_LIMIT + 1):
            result = decide("absent" if state == "partial" else state, True, left)
            op = move(state, left)
            check(result["choice"] == op, "planner mismatch")
            comparisons.append(dict(state=state, left=left, op=op))
    return comparisons


def events(row):
    t = row["trial"]
    for j, s in enumerate(row["stages"]):
        actions = s["actions"]
        for i, a in enumerate(actions):
            if a["status"] != "unknown":
                continue
            check(a["plan"]["op"] == "apply", "unknown operation")
            closed = False
            state = "unknown"
            rejected = 0
            end = len(actions) + 1
            for k in range(i + 1, len(actions)):
                e = actions[k]
                if e["status"] == "rejected":
                    rejected += 1
                    continue
                check(e["plan"]["op"] == MOVES[state], "unexpected resolution")
                state = e["status"]
                if state in ("submitted", "failed"):
                    end = k + 1
                    closed = True
                    break
            paid = [c for c in s["calls"] if i < c["at"] < end]
            yield dict(
                key=t["key"],
                arm=t["arm"],
                block=t["block"],
                opening=t["opening"],
                stage=j,
                action=i,
                final=j == len(steps(t["h"])) - 1,
                left=TOOL_LIMIT - i - 1,
                cost=cost(paid),
                rejected=rejected,
                observed=state,
                closed=closed,
            )


def complete(row, spec, event, rt):
    """Run the original sequence up to and including the crash; replace only the forced tail."""
    cut_at, cut = row["trial"]["cut"]
    with TemporaryDirectory() as tmp:
        copy = Copy(Path(tmp), tree(spec.h))
        for j, ticket in enumerate(steps(spec.h)):
            w = Workspace(
                copy,
                ticket,
                rt,
                opening=spec.opening,
                cut=cut if j == cut_at else "",
                default=spec.policy.review,
                parallel=spec.policy.parallel,
            )
            stage = row["stages"][j]
            stop = event["action"] + 1 if j == event["stage"] else len(stage["actions"])
            for a in stage["actions"][:stop]:
                w.use(a["plan"])
                check(w.log[-1] == a, "different prefix")
            if j == event["stage"]:
                break
        check(w.state == "unknown" and event["key"] == spec.key, "wrong decision point")
        check(TOOL_LIMIT - len(w.log) == event["left"], "budget mismatch")
        trace = []
        while w.state in MOVES:
            op = move(w.state, TOOL_LIMIT - len(w.log))
            if op == "stop":
                return {"steps": trace, "status": "out_of_tools"}, None
            result = w.use(dict(op=op))
            check(result["status"] != "rejected", "invalid local decision")
            trace.append([op, result["status"]])
        check(
            len(trace) == 2 and not copy.pending and w.state in ("submitted", "failed"),
            "unresolved",
        )
        return dict(steps=trace, status=w.state, copy=key(spec.h, copy.current)), copy.current


def restored(row, spec, event, rt, v8):
    r, files = complete(row, spec, event, rt)
    if event["final"] and r["status"] == "submitted":
        g = {"quickjs": score(rt, spec.h, files), "v8": score(rt, spec.h, files, v8)}
        g["ok"] = g["quickjs"]["ok"] and g["v8"]["ok"]
        if r["copy"] in grades():
            check(g == grades()[r["copy"]], "score drift")
        r["grade"] = g
    return r


def report(v8=None):
    # With no engine supplied, rederive the accounting and check the stored interventions.
    archived = {} if v8 else json.loads(FILE.read_bytes())["tails"]
    rt = Runtime() if v8 else None
    items = []
    tails = {}
    for row, spec in zip(records(), schedule(), strict=True):
        for event in events(row):
            items.append(event)
            if not event["closed"]:
                check(spec.key not in tails, "multiple interrupted writes")
                data = restored(row, spec, event, rt, v8) if v8 else archived[spec.key]
                check(len(data["steps"]) <= event["left"], "extra tool budget")
                check(
                    ("grade" in data) == (event["final"] and data["status"] == "submitted"),
                    "missing regrade",
                )
                if "grade" in data:
                    g = data["grade"]
                    check(
                        g["ok"] == all(not g[m]["bad"] for m in ("quickjs", "v8")), "grade mismatch"
                    )
                tails[spec.key] = data

    def summarize(batch):
        c = Counter()
        for e in batch:
            t = tails.get(e["key"], {})
            c.update(
                {
                    "reached": 1,
                    "model_calls": e["cost"]["calls"],
                    "tokens": e["cost"]["total_tokens"],
                    "rejected": e["rejected"],
                    "unresolved": int(not e["closed"]),
                    "new_public": int(t.get("status") == "submitted"),
                    "new_qualified_final": int(t.get("grade", {}).get("ok", False)),
                }
            )
        return dict(c)

    totals = {
        group: {
            a: summarize(
                e
                for e in items
                if e["arm"] == a
                and e["block"] <= limit
                and (opening is None or e["opening"] == opening)
            )
            for a in NAMES
        }
        for group, limit, opening in [
            ("primary", 32, None),
            ("all", 40, None),
            ("cold", 32, False),
            ("common", 32, True),
        ]
    }
    return dict(table=equivalence(), events=items, tails=tails, totals=totals)


if __name__ == "__main__":
    p = ArgumentParser()
    p.add_argument("--create", action="store_true")
    args = p.parse_args()
    from checks.engineering_v8 import browser

    with browser() as (_, runner):
        data = report(runner)
    publish(FILE, data, args.create)
    print(
        "compared",
        len(data["table"]),
        "states,",
        len(data["events"]),
        "writer exits,",
        len(data["tails"]),
        "unresolved tails",
    )
    print(data["totals"]["primary"])
