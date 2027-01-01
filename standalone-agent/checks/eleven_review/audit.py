"""Read-only accounting and independent receipt checks. No JS, desktop, or network."""
from __future__ import annotations

from collections import Counter
from pathlib import Path

from checks.eleven.campaign import archive, schedule, Ledger, BUDGET, PRIMARY, CAP
from checks.engineering.ledger import check
from discovery.record import digest, encode
from engineering.workspace import revision, patch
from integrated_agent.writer import CRASH
from integrated_agent.storage import sha
from deliberation.loop import Forecast, observed, investigate
from deliberation.proposals import request
from deliberation.work import Bench, bodies, module, BASE, ENTRY

HERE = Path(__file__).resolve().parent
METER = ("input_tokens", "output_tokens", "total_tokens")


def usage(recs):
    a = [v["reply"] for v in recs]
    return dict(
        requests=len(a),
        unmetered=sum("total_tokens" not in r for r in a),
        errors=dict(Counter(r.get("error") or r["end"] for r in a if "plan" not in r)),
        **{k: sum(r.get(k, 0) for r in a) for k in METER},
    )


def check_delivery(task, path, files, cut):
    delivery = path["delivery"]
    if path["version"] is None:
        check(delivery is None, "delivery without candidate")
        return 0, 0
    check(delivery is not None and delivery["version"] == path["version"], "wrong handoff")
    decision = path["decision"]
    ticket = Bench(task).ticket(decision["evidence"])
    check(ticket.binding() == delivery["ticket"], "unbound witness")
    actions = delivery["actions"]
    plan = actions[0]["plan"]
    after = patch(BASE, plan["edits"])
    check(after == files[path["version"]] and revision(after) == path["version"], "different code")
    scope = dict(
        scope=ticket.binding(),
        base=revision(BASE),
        final=path["version"],
        edits=[[ENTRY, sha(BASE[ENTRY]), after[ENTRY]]],
    )
    io = [
        dict(intent=digest(scope), files=[ENTRY], cut=cut),
        dict(exit=CRASH if cut else 0, sent=[ENTRY]),
    ]
    ops = ["apply"]
    if cut:
        ops += ["status", "verify" if cut == "after" else "retry"]
        check(actions[0]["status"] == "unknown", "ignored interruption")
        check(actions[1]["status"] == ("written" if cut == "after" else "absent"), "missing status")
    if cut == "before":
        io.extend([dict(observed="absent", remaining=[ENTRY]), dict(exit=0, sent=[ENTRY])])
    io.append(dict(observed="written", remaining=[]))
    check([a["plan"]["op"] for a in actions] == ops and delivery["io"] == io, "invalid retry")
    (ev,) = delivery["tests"]
    check(
        ev["binding"] == digest([ticket.binding(), revision(BASE), revision(after)]),
        "stale evidence",
    )
    check(
        delivery["submitted"]
        == (delivery["status"] == "submitted")
        == (actions[-1]["status"] == "submitted"),
        "false completion",
    )
    if delivery["submitted"]:
        check(
            ev["mandatory"]
            == [dict(ok=True, observation=digest(observed(r["output"]))) for r in ticket.tests],
            "missing required observation",
        )
    return len(actions), ev["cells"]


def audit(data=None):
    data = archive() if data is None else data
    contract = data["contract"]
    info = contract["connection"]
    check(
        (info["provider"], info["model"], info["protocol"])
        == ("aliyun", "qwen4-max", "openai-responses"),
        "unexpected route",
    )
    ledger = Ledger(contract, archived=data["calls"])
    stats = Counter()
    arm_calls = {k: [] for k in (*PRIMARY, "direct", "greedy", "dispute")}
    for row, (d, mode, spec) in zip(data["items"], schedule(), strict=True):
        check(row["spec"] == spec and set(row["paths"]) == set(spec["arms"]), "different schedule")
        task = d.task(mode)
        if not mode:
            initial = ledger.ask(d, mode, "initial", request(task))
            for group in arm_calls.values():
                group.append(data["calls"][d.name + "-initial"])
        drafts = bodies(initial)
        versions = {revision(module(b)): module(b) for b in drafts}
        slate = [Forecast(**f) for f in row["slate"]]
        check(
            list(versions) == [f.version for f in slate] and task.binding() == row["task"],
            "forecast detached from code",
        )
        check(
            row["forecast_cells"] == len(slate) * (len(task.public) + len(task.offers)),
            "wrong forecast bill",
        )
        stats["forecast_cells"] += row["forecast_cells"]
        for arm in spec["arms"]:
            slot = f"{d.name}-{mode}-{arm}"
            path = row["paths"][arm]
            decision = path["decision"]
            repeats = iter([r for step in decision["steps"] for r in step["repeat"]])

            def repeat(key, points):
                r = next(repeats)
                check(slate[r["id"]].version == key, "foreign repeat")
                return r["cells"]

            got = investigate(task, slate, arm, BUDGET, d.lookup(mode), repeat, ledger.log(slot))
            check(
                next(repeats, None) is None and digest(got) == digest(decision),
                "altered prediction, retraction, decision or receipt",
            )
            check(
                0 <= got["remaining"] <= BUDGET and got["lookups"] == 3 * len(got["steps"]),
                "inconsistent credits",
            )
            chosen = got["chosen"]
            files = versions.copy()
            if not chosen and not got["held"] and drafts and arm in PRIMARY:
                q = request(task, drafts, got["evidence"])
                reply = ledger.ask(d, mode, arm, q)
                arm_calls[arm].append(data["calls"][ledger.slots[slot]])
                fix = path["repair"]
                check(
                    fix["request"] == digest(q) and fix["response"] == digest(reply), "repair swap"
                )
                expected = [observed(r["output"]) for r in list(task.public) + got["evidence"]]
                checks = iter(fix["checks"])
                for b in bodies(reply):
                    key = revision(module(b))
                    if key in files:
                        continue
                    files[key] = module(b)
                    entry = next(checks)
                    stats["repair_cells"] += len(entry["cells"])
                    check(
                        key == entry["version"]
                        and entry["passed"] == (encode(entry["cells"]) == encode(expected)),
                        "ignored a confirmed counterexample",
                    )
                    if entry["passed"]:
                        chosen = key
                        break
                check(next(checks, None) is None, "unearned new proposal")
            else:
                check(path["repair"] is None, "unplanned repair")
            check(chosen == path["version"], "wrong selected candidate")
            a, c = check_delivery(task, path, files, spec["cut"])
            stats.update(
                paths=1,
                questions=len(got["steps"]),
                lookups=got["lookups"],
                countercheck_cells=got["checks"],
                handoff_actions=a,
                acceptance_cells=c,
                credits=BUDGET - got["remaining"],
                interruptions=int(bool(spec["cut"] and a)),
            )
    check(
        ledger.calls == data["calls"]
        and ledger.slots == data["slots"]
        and ledger.events == data["events"],
        "unreconciled questions or events",
    )
    check(len(ledger.calls) <= CAP and len(ledger.slots) <= CAP, "over cap")
    return dict(
        study=contract["protocol"],
        archive=digest(data),
        operations=dict(stats),
        physical=usage(ledger.calls.values()),
        logical_slots=len(ledger.slots),
        per_arm={k: usage(v) for k, v in arm_calls.items()},
    )


if __name__ == "__main__":
    print(encode(audit()))
