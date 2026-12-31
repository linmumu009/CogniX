"""Replay local execution and evaluate frozen judgments on separate consumer inputs."""
from __future__ import annotations

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.green_review.engines import Engines
from checks.duty.summary import price
from decision_agent.model import parse_json
from discovery.record import digest
from engineering.workspace import revision
from engineering.runner import failures
from . import archive, campaign, clients, edits, finite, lab, score

CALIBRATION = archive.HERE / "calibration.json"
GRADES = archive.HERE / "grades.json"
ENGINE = archive.HERE / "engines.json"
PANELS = ("archive", "control", "fresh")


def case(name, engine=None):
    if engine:
        engine.key = name
        engine.stage = "scope"
    f = edits.module(name)
    a = lab.screen(f, engine)
    check(not failures(a), "initial calibration failure")
    d = lab.observe(f, engine)
    g = score.evaluate(f, engine)
    check(not d["gaps"], "missing observations")
    violations = clients.charter().violations(campaign.fields(d))
    check(
        all((not ok) == bool(violations & (1 << i)) for i, ok in enumerate(g["pass"])),
        "different role outcome",
    )
    return {
        "revision": revision(f),
        "fields": campaign.fields(d),
        "review": digest(d),
        "public": a,
        "external": g,
    }


def confirm(engine=None):
    if engine:
        return {k: case(k, engine) for k in edits.ITEMS}
    with ThreadPoolExecutor(4) as pool:
        return dict(zip(edits.ITEMS, pool.map(case, edits.ITEMS), strict=True))


def calibrate(create=False):
    from checks.engineering_v8 import browser

    with browser() as (_, v8):
        engines = Engines(v8)
        data = confirm(engines)
    check(not engines.different, "different client observations")
    out = {
        "programs": data,
        "counts": dict(engines.counters),
        "disagreements": engines.different,
        "theory": finite.totals(),
    }
    print("calibrated", len(data), out["counts"])
    publish_or_check(CALIBRATION, out, create)


def replay(item, engine=None):
    t, row = item
    paid = iter(row["calls"])

    def recall(*_):
        a = next(paid)
        return {k: a[k] for k in ("us", "reply", "debit")}

    trace, modules = campaign.run(t, recall, row["contract"], engine, row["us"])
    check(next(paid, None) is None and digest(trace) == digest(row), "changed audit path")
    if engine:
        engine.stage = "assessment"
    assessment = {}
    for name, module in modules.items():
        log = row["attempts"][name]
        check(revision(module) == log["revision"], "different artifact")
        if t.cohort == "fresh" or name == "replacement":
            stage = 0 if name == "start" else 1
            source = next(
                c["reply"]["plan"]["source"] for c in row["calls"] if c["debit"]["stage"] == stage
            )
            text = (
                edits.module(t.name)[edits.MODULE]
                if name == "start"
                else modules["start"][edits.MODULE]
            )
            if not log.get("unchanged"):
                text = "\n".join(source.splitlines()) + "\n"
            check(text == module[edits.MODULE], "source mismatch")
        assessment[name] = score.evaluate(module, engine)
        if failures(log["screen"]):
            assessment[name]["pass"] = [False] * len(clients.PROFILES)
    return {"trial": t.key, "assessment": assessment}


def single(row, assessment, index, arm):
    old = assessment["start"]["pass"][index]
    act = row["roles"][index][arm]
    veto = act["veto"]
    outcome = act["outcome"]
    ok = bool(outcome and assessment[outcome]["pass"][index])
    must = not old
    check((outcome != "start") == veto, "unlicensed edit")
    calls = [c for c in row["calls"] if c["purpose"] == "repair"] if veto else []
    check(len(calls) == int(veto), "missing shared repair")
    view = row["us"]
    local = sum(
        us
        for key, us in view.items()
        if key == "start-public"
        or (key == "start-review" and arm != "public")
        or (key.startswith("replacement") and veto)
    )
    return {
        "n": 1,
        "eligible": int(old),
        "good": int(ok),
        "gained": int(ok and not old),
        "lost": int(old and not ok),
        "false_veto": int(old and veto),
        "caught": int(must and veto),
        "unseen": int(must and not veto),
        "hold": int(outcome is None),
        "bad": int(bool(outcome) and not ok),
        "false_hold": int(old and not outcome),
        "inconclusive": int(act["status"].startswith("unresolved")),
        "queries": act["spent"],
        "local_us": local,
        **price(calls),
    }


def report(rows, results):
    pairs = list(zip(rows, results, strict=True))
    check(all(r["trial"]["key"] == g["trial"] for r, g in pairs), "mismatched grades")
    calls = [a for r in rows for a in r["calls"]]
    out = {
        "physical": price(calls),
        "drafts": price([c for c in calls if c["purpose"] == "draft"]),
        "errors": dict(
            Counter(a["reply"].get("error", a["reply"].get("end", "ok")) for a in calls)
        ),
        "excluded": {r["trial"]["key"]: r["excluded"] for r in rows if not r["roles"]},
    }
    for panel in PANELS:
        members = [(r, g) for r, g in pairs if r["trial"]["cohort"] == panel and r["roles"]]
        table = {}
        for arm in campaign.ARMS:
            counts = Counter()
            for row, grade in members:
                for i in range(len(clients.PROFILES)):
                    counts.update(single(row, grade["assessment"], i, arm))
            check(
                counts["good"] + counts["bad"] + counts["hold"] == counts["n"]
                and counts["gained"] - counts["lost"] == counts["good"] - counts["eligible"],
                "incorrect grade",
            )
            table[arm] = dict(counts)
        out[panel] = table
    return out


def show(stats):
    print("scope physical", stats["physical"], stats["errors"])
    for p in PANELS:
        print(p, "role exposures, eligible, good, false vetoes, bad, holds, queries, inconclusive")
        for a, r in stats[p].items():
            print(
                a,
                *[
                    r.get(k, 0)
                    for k in (
                        "n",
                        "eligible",
                        "good",
                        "false_veto",
                        "bad",
                        "hold",
                        "queries",
                        "inconclusive",
                    )
                ],
            )


def run(create, dual=False):
    from .ledger import records, RECEIPTS, SEAL

    rows = records()
    pairs = list(zip(campaign.schedule(), rows, strict=True))
    if dual:
        from checks.engineering_v8 import browser

        with browser() as (_, v8):
            engine = Engines(v8)
            results = [replay(x, engine) for x in pairs]
        publish_or_check(
            ENGINE,
            {
                "counts": dict(engine.counters),
                "disagreements": engine.different,
                "digest": digest(results),
            },
            create,
        )
    else:
        with ThreadPoolExecutor(4) as pool:
            results = list(pool.map(replay, pairs))
    out = {
        "results": results,
        "summary": report(rows, results),
        "archive": text_hash(RECEIPTS),
        "seal": text_hash(SEAL),
    }
    publish_or_check(GRADES, out, create and not dual)
    show(out["summary"])


def tables():
    from .ledger import records, RECEIPTS, SEAL

    g = parse_json(GRADES.read_text("utf8"))
    check(g["archive"] == text_hash(RECEIPTS) and g["seal"] == text_hash(SEAL), "changed sources")
    stats = report(records(), g["results"])
    check(stats == g["summary"], "changed outcomes")
    show(stats)
