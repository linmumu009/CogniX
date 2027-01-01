"""Re-execute whole programs against original and new expected calls in two engines."""
from __future__ import annotations

from collections import Counter
from dataclasses import replace
from discovery.record import encode, digest, load, save
from engineering.workspace import revision
from integrated_agent.runtime import Runtime
from checks.engineering.ledger import check
from checks.engineering_v8 import browser
from checks.eleven.campaign import archive
from checks.eleven.services import domains
from checks.eleven.score import assess, GRADES
from deliberation.work import module
from challenge_agent.agent import PHASES
from .campaign import HERE, check_seal, RESULT, sources
from .fresh import fresh

FILE = HERE / "results.json"


def aggregate(paths, grades):
    stats = {}
    cases = {}
    for row in paths:
        n = row["name"]
        m = row["mode"]
        group = "full" if row["drop"] is None else "missing"
        key = f'{n}-{m}-{row["drop"]}'
        cases[key] = {}
        prev = first = None
        previous_choice = None
        possible = any(grades[n][k]["configs"][m]["ok"] for k in row["slate"])
        cost = row["initial"]["budget"] - row["initial"]["remaining"]
        queries = len(row["initial"]["steps"])
        for phase in PHASES:
            events = [e for e in row["events"] if e["intent"]["kind"] == phase]
            cost += sum(e["intent"]["cost"] for e in events)
            queries += len(events)
            choice = row["choices"][phase]
            delivered = bool(choice)
            if phase == "combined":
                delivered = bool(row["delivery"] and row["delivery"]["submitted"])
                if delivered:
                    check(row["delivery"]["version"] == choice, "stale version")
            errors = []
            if choice:
                info = grades[n][choice]
                result = info["configs"][m]
                errors = (
                    list(range(47))
                    if info["invalid"]
                    else sorted(set(result["quick"] + result["v8"]))
                )
            old = delivered and not any(i < 31 for i in errors)
            good = delivered and not errors
            if prev is None:
                first = good
            metrics = stats.setdefault(group + "_" + phase, Counter())
            metrics.update(
                n=1,
                ok=good,
                original=old,
                escaped=delivered and not good,
                held=not delivered,
                lost=prev is True and not good,
                rescued=prev is False and good,
                changed=prev is not None and choice != previous_choice,
                lost_baseline=first and not good,
                rescued_baseline=good and not first,
                available=possible,
                held_with_good=not delivered and possible,
                held_without_good=not delivered and not possible,
                spend=cost,
                queries=queries,
            )
            if phase == "combined":
                metrics.update(
                    local_cells=row["extra_cells"],
                    additional=len(row["events"]),
                    residual=sum(e["intent"]["kind"] == "residual" for e in row["events"]),
                    expanded=sum(e["intent"]["kind"] == "expanded" for e in row["events"]),
                    recombinations=len(row["attempts"]),
                )
                check(cost == row["spent"] and queries == len(row["acquired"]), "query ledger")
            cases[key][phase] = dict(ok=good, original=old, errors=errors, delivered=delivered)
            prev = good
            previous_choice = choice
    return dict(summary={k: dict(v) for k, v in stats.items()}, cases=cases)


def score(create):
    check_seal()
    check(not create or not FILE.exists(), "locked results")
    rows = load(RESULT)
    initial = archive()
    old = load(GRADES)["table"]
    scores = {}
    rt = Runtime()
    with browser() as (version, v8):
        for d in domains():
            item = next(r for r in initial["items"] if r["spec"]["name"] == d.name)
            drafts, _ = sources(initial, item)
            files = {revision(module(b)): module(b) for b in drafts}
            for row in rows:
                if row["name"] != d.name:
                    continue
                for a in row["attempts"]:
                    f = module(a["body"])
                    files[revision(f)] = f
            # Use the same original assessment; run the extra 16 separately.
            tail = replace(d, holdout=tuple(fresh(d)))
            table = {}
            for k, f in files.items():
                a = assess(rt, v8, d, f)
                if k in old[d.name]:
                    check(digest(a) == digest(old[d.name][k]), "changed primary grade")
                b = assess(rt, v8, tail, f)
                check(a["invalid"] == b["invalid"], "syntax instability")
                if not a["invalid"]:
                    check(
                        encode(a["cells"][:15]) == encode(b["cells"][:15]),
                        "nondeterministic outputs",
                    )
                    a["cells"] += b["cells"][15:]
                    for l, r in zip(a["configs"], b["configs"], strict=True):
                        for engine in ("quick", "v8"):
                            check(
                                [i for i in l[engine] if i < 15]
                                == [i for i in r[engine] if i < 15],
                                "nondeterministic engine",
                            )
                            l[engine].extend(i + 16 for i in r[engine] if i >= 15)
                        l["status"].update(
                            {str(int(i) + 16): v for i, v in r["status"].items() if int(i) >= 15}
                        )
                        l["extra_expected"] = r["expected"]
                        l["ok"] = l["ok"] and r["ok"]
                table[k] = a
            scores[d.name] = table
            print(d.name, len(files), flush=True)
    result = dict(paths=digest(rows), grades=scores, **aggregate(rows, scores))
    if create:
        save(FILE, dict(result, chrome=version))
    else:
        saved = load(FILE)
        saved.pop("chrome")
        check(digest(result) == digest(saved), "different post-outcome scores")
    print(encode(result["summary"]))
