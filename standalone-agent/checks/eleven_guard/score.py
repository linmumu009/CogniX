"""Evaluate the final-review experiment without feeding grades to the policy."""
from __future__ import annotations
from collections import Counter
from dataclasses import replace
from fractions import Fraction

from checks.eleven.campaign import archive
from checks.eleven_extra.fresh import fresh
from checks.eleven_extra.score import FILE as PREVIOUS
from checks.engineering.ledger import check
from checks.engineering_v8 import browser
from checks.green_review.engines import same_cell
from deliberation.loop import investigate, observed, Forecast
from deliberation.work import module, ENTRY, API
from discovery.record import digest, load, save, encode
from engineering.workspace import revision
from integrated_agent.runtime import Runtime, probe
from review_choice import RULES, plan
from .campaign import HERE, RESULT, frozen, tasks
from .cross import cross, deployments

FILE = HERE / "results.json"


def expected(d, m):
    return [observed(cross(d.name, m, x)) for x in d.public + d.menu + d.holdout + tuple(fresh(d))]


def evaluate(d, f, rt, v8):
    inputs = d.public + d.menu + d.holdout + tuple(fresh(d))
    programs = [probe(API, x) for x in inputs]
    obj = rt.compile(f, [ENTRY])
    cells = rt.run(obj, programs)
    checks = []
    for m in (0, 1):
        target = expected(d, m)
        flags = v8(
            obj,
            {
                str(i): same_cell(p, y)
                for i, (p, y) in enumerate(zip(programs, target, strict=True))
            },
        )
        bad = [
            i for i, (v, y) in enumerate(zip(cells, target, strict=True)) if encode(v) != encode(y)
        ]
        chrome = [i for i in range(47) if flags[str(i)] != "pass"]
        checks.append(
            dict(ok=not bad and not chrome, quick=bad, v8=chrome, expected=digest(target))
        )
    return dict(cells=cells, configs=checks)


def inventory(rows):
    versions = {}
    for row, (header, d, _, _, _, bodies, _, start) in zip(rows, tasks(archive()), strict=True):
        check(all(row[k] == v for k, v in header.items()), "wrong deployment order")
        if not start:
            start = row["preview"]
            bank = versions.setdefault(d.name, {})
            for b in [*bodies, *(a["body"] for a in start["attempts"])]:
                bank[revision(module(b))] = module(b)
        check(row["prefix"] == digest(start), "different starting point")
    return versions


def verify_check(result, task, rule, lookup, start, bank, files):
    from checks.eleven_review.audit import check_delivery

    expanded, p = plan(task, start, rule)
    check(result["plan"] == p, "different review plan")
    leader = p["version"]
    k = p["index"]
    if k is None:
        check(
            result["delivery"] is None
            and result["check"] is None
            and result["cost"] == 0
            and result["chosen"] == leader,
            "unasked change",
        )
        return
    q = task.offers[k]
    cells = bank[leader]["cells"]
    forecast = Forecast(leader, tuple(cells[:3]), (cells[3 + k],))

    def repeat(key, points):
        check(key == leader and points == [task.public[0]["input"], q.point], "wrong recheck")
        return [cells[0], cells[3 + k]]

    step = investigate(replace(task, offers=(q,)), [forecast], "coverage", q.cost, lookup, repeat)
    check(
        digest(step) == digest(result["check"])
        and result["cost"] == q.cost
        and result["chosen"] == step["chosen"],
        "incorrect countercheck",
    )
    check_delivery(
        expanded,
        dict(
            version=result["chosen"],
            delivery=result["delivery"],
            decision=dict(evidence=start["acquired"] + step["evidence"]),
        ),
        files,
        "",
    )


def aggregate(rows, grades):
    previous = load(PREVIOUS)["grades"]
    programs = inventory(rows)
    check(
        {n: set(t) for n, t in grades.items()} == {n: set(t) for n, t in programs.items()},
        "new grade list",
    )
    for d, m in deployments():
        target = expected(d, m)
        for key, v in grades[d.name].items():
            g = v["configs"][m]
            quick = [
                i
                for i, (x, y) in enumerate(zip(v["cells"], target, strict=True))
                if encode(x) != encode(y)
            ]
            check(
                g["quick"] == quick
                and g["expected"] == digest(target)
                and g["ok"] == (not quick and not g["v8"]),
                "wrong crossed score",
            )
            if key in previous[d.name]:
                check(
                    digest(previous[d.name][key]["cells"]) == digest(v["cells"]),
                    "changed program behavior",
                )
    groups = {}
    cases = {}
    for row, (spec, d, task, lookup, _, bodies, slate, prior) in zip(
        rows, tasks(archive()), strict=True
    ):
        start = prior or row["preview"]
        m = spec["mode"]
        group = ("cross" if spec["crossed"] else "seen") + (
            "_full" if row["drop"] is None else "_missing"
        )
        code = f'{group}-{d.name}-{m}-{spec["drop"]}'
        bank = (grades if spec["crossed"] else previous)[d.name]
        files = {
            revision(module(b)): module(b)
            for b in [*bodies, *(a["body"] for a in start["attempts"])]
        }
        current = start["choices"]["combined"]
        good = bool(current and bank[current]["configs"][m]["ok"])
        if current:
            from checks.eleven_review.audit import check_delivery

            expanded, _ = plan(task, start, "stop")
            check_delivery(
                expanded,
                dict(
                    version=current,
                    delivery=start["delivery"],
                    decision=dict(evidence=start["acquired"]),
                ),
                files,
                "",
            )
        menu = row["checks"]["stop"]["plan"]["menu"] if current else []
        misses = bank[current]["configs"][m]["quick"] if current else []
        possible = [i for i in menu if i + 3 in misses]
        counter = groups.setdefault(group, Counter())
        counter.update(
            n=1,
            reviewable=bool(menu),
            recoverable_error=bool(possible),
            random=Fraction(len(possible), len(menu)) if menu else Fraction(),
            prefix_cost=start["spent"],
            prefix_queries=len(start["acquired"]),
        )
        out = dict(available=menu, exposes=possible, good=good, first=current, choices={})
        for rule in RULES:
            r = row["checks"][rule]
            verify_check(r, task, rule, lookup, start, bank, files)
            blocked = bool(current and not r["chosen"])
            selected = r["plan"]["index"]
            check(blocked == (selected in possible), "unconfirmed block")
            metrics = dict(
                ok=good and not blocked,
                escaped=bool(r["chosen"] and not good),
                held=not r["chosen"],
                wrong_hold=blocked and good,
                caught=blocked and not good,
                cost=r["cost"],
                questions=selected is not None,
            )
            counter.update({rule + "_" + k: int(v) for k, v in metrics.items()})
            out["choices"][rule] = dict(index=selected, **metrics)
        a, b = [out["choices"][k]["caught"] for k in ("neighbor", "coverage")]
        counter.update(
            neighbor_only=a and not b,
            coverage_only=b and not a,
            differing=out["choices"]["neighbor"]["index"] != out["choices"]["coverage"]["index"],
        )
        cases[code] = out
    for g in groups.values():
        g["random"] = str(g["random"])
    return dict(summary=groups, cases=cases)


def score(create):
    frozen()
    check(not create or not FILE.exists(), "already graded")
    rows = load(RESULT)
    versions = inventory(rows)
    rt = Runtime()
    table = {}
    with browser() as (version, v8):
        for d, m in deployments():
            if m:
                continue
            table[d.name] = {k: evaluate(d, v, rt, v8) for k, v in versions[d.name].items()}
            print(d.name, len(table[d.name]), flush=True)
    result = dict(actions=digest(rows), grades=table, **aggregate(rows, table))
    if create:
        save(FILE, dict(result, chrome=version))
    else:
        old = load(FILE)
        old.pop("chrome")
        check(digest(result) == digest(old), "guard grade changed")
    print(encode(result["summary"]))


def verify():
    frozen()
    rows = load(RESULT)
    info = load(FILE)
    check(info["actions"] == digest(rows), "detached review scores")
    for k, v in aggregate(rows, info["grades"]).items():
        check(digest(v) == digest(info[k]), "different review summary")
    return info["summary"]
