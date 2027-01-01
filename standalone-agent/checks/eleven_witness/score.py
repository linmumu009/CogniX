"""Grade frozen standards-backed and model proposals on all four settings."""
from __future__ import annotations
from collections import Counter

from checks.eleven_guard.cross import switches
from checks.eleven_review.audit import check_delivery
from checks.engineering.ledger import check
from checks.engineering_v8 import browser
from checks.green_review.engines import same_cell
from deliberation.loop import Forecast, investigate, observed
from deliberation.work import API, ENTRY, module
from discovery.record import encode, digest, save, load
from engineering.workspace import revision
from integrated_agent.runtime import Runtime, probe

from .campaign import original, more, proposals, frozen, lookup, panels, setups, FILE, HERE

RESULT = HERE / "results.json"
INTERVALS = (("original", 0, 47), ("prior", 47, 303), ("menu", 303, 559), ("reserved", 559, 815))


def audit_one(row, expected, task, key, cells, files, index, budget):
    check(row["versions"] == expected, "reordered proposals")
    get = lambda k, p: cells[k]["values"][index[encode(p)]]
    slate = [
        Forecast(
            k,
            tuple(get(k, r["input"]) for r in task.public),
            tuple(get(k, o.point) for o in task.offers),
        )
        for k in expected
    ]
    log = []

    def emit(kind, entry):
        log.append([kind, digest(entry)])

    def retry(k, points):
        return [get(k, p) for p in points]

    result = investigate(task, slate, "dispute", budget, lookup(key, task), retry, emit)
    p = row["path"]
    check(
        row["log"] == log
        and digest(result) == digest(p["decision"])
        and not p["repair"]
        and p["version"] == result["chosen"],
        "unearned choice",
    )
    check_delivery(task, p, files, "")
    check(not p["version"] or p["delivery"]["submitted"], "not delivered")
    return result


def summarize(rows, cells):
    inputs = original() + more()
    index = {encode(p): i for i, p in enumerate(inputs)}
    model, standard = proposals()
    options = {
        name: [revision(module(b)) for b in bodies]
        for name, bodies in (("model", model), ("standard", standard))
    }
    files = {revision(module(b)): module(b) for b in model + standard}
    check(set(files) == set(cells) and len(index) == 815, "incomplete witnessing")
    results = {}
    for key, base, prior, evidence in setups():
        group = rows[key]
        a, b = map(int, key)
        target = [observed(switches("fold", p, a, b)) for p in inputs]
        grades = {}
        for code, result in cells.items():
            status = result["disagree"]
            check(len(result["values"]) == 815, "incomplete assessment")
            wrong = [
                i for i, y in enumerate(result["values"]) if y != target[i] and str(i) not in status
            ]
            counts = {k: sum(l <= i < r for i in wrong) for k, l, r in INTERVALS}
            grades[code] = dict(
                ok=not wrong and not status,
                wrong=wrong,
                uncertain=len(status),
                reserved_ok=not counts["reserved"] and not any(int(i) >= 559 for i in status),
                counts=counts,
            )
        check(group["start"] == prior and prior in options["model"], "unexpected starting point")

        def metrics(k, path):
            return dict(
                n=1,
                ok=bool(k and grades[k]["ok"]),
                held=k is None,
                wrong=bool(k and grades[k]["wrong"]),
                uncertain=bool(k and grades[k]["uncertain"]),
                reserved_ok=bool(k and grades[k]["reserved_ok"]),
                questions=len(path["steps"]),
                lookups=path["lookups"],
                cost=path["budget"] - path["remaining"],
            )

        controls = {}
        for name, order in options.items():
            path = audit_one(group["cold"][name], order, base, key, cells, files, index, 3)
            controls[name] = dict(chosen=path["chosen"], **metrics(path["chosen"], path))
        required = list(base.public) + evidence
        viable = [
            k
            for k in options["standard"]
            if k != prior
            and all(
                cells[k]["values"][index[encode(r["input"])]] == observed(r["output"])
                for r in required
            )
        ]
        check(group["options"] == viable, "wrong evidence filtering")
        counts = {"seen": Counter(), "unseen": Counter()}
        for trial, (section, n, job) in zip(group["trials"], panels(base, evidence), strict=True):
            check(trial["section"] == section and trial["index"] == n, "reordered inputs")
            path = audit_one(trial, [prior, *viable[:3]], job, key, cells, files, index, 1)
            choice = path["chosen"]
            counter = counts[section]
            m = metrics(choice, path)
            counter.update(m)
            shared = False
            if path["steps"]:
                question = index[encode(path["steps"][0]["input"])]
                shared = len({encode(cells[k]["values"][question]) for k in options["model"]}) == 1
            lost = grades[prior]["ok"] and not m["ok"]
            changed = prior != choice
            check(
                not changed or (path["steps"] and path["steps"][0]["retracted"]), "changed on trust"
            )
            counter.update(
                initial=grades[prior]["ok"],
                changed=changed,
                rescued=m["ok"] and not grades[prior]["ok"],
                lost=lost,
                retained=m["ok"] and grades[prior]["ok"],
                shared_rejected=changed and shared,
            )
        results[key] = dict(grades=grades, prior=prior, controls=controls, counters=counts)
    return results


def score(create):
    frozen()
    check(not create or not RESULT.exists(), "results already frozen")
    inputs = original() + more()
    bodies = [probe(API, p) for p in inputs]
    table = {}
    rt = Runtime()
    rows = load(FILE)
    with browser() as (version, v8):
        for group in proposals():
            for source in group:
                files = module(source)
                compiled = rt.compile(files, [ENTRY])
                values = rt.run(compiled, bodies)
                check(len(values) == len(inputs), "assessment incomplete")
                flags = v8(
                    compiled, {str(i): same_cell(body, values[i]) for i, body in enumerate(bodies)}
                )
                different = {
                    i: v for i, v in flags.items() if v != "pass" or "value" not in values[int(i)]
                }
                table[revision(files)] = dict(values=values, disagree=different)
                print(len(table), len(different), flush=True)
    report = summarize(rows, table)
    result = dict(actions=digest(rows), table=table, report=report)
    if create:
        save(RESULT, dict(result, chrome=version))
    else:
        old = load(RESULT)
        old.pop("chrome")
        check(digest(result) == digest(old), "changed witness result")
    print(encode(summary(report)))


def summary(report):
    return {
        k: dict(
            cold={n: s["ok"] for n, s in v["controls"].items()},
            prior=v["grades"][v["prior"]]["counts"],
            **v["counters"],
        )
        for k, v in report.items()
    }


def verify():
    frozen()
    data = load(RESULT)
    rows = load(FILE)
    check(data["actions"] == digest(rows), "changed decisions")
    report = summarize(rows, data["table"])
    check(digest(report) == digest(data["report"]), "different witness grades")
    return summary(report)
