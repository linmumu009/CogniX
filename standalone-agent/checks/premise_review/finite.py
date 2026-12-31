"""A separate last check for bounded jobs. It cannot rewrite any sealed release decision."""

from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor

from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.premise_grid import ledger, campaign, grading
from checks.premise_grid.catalog import domain
from checks.premise_paths import ledger as previous
from checks.premises import ledger as primary
from decision_agent.model import parse_json
from discovery.record import digest, encode
from premise_agent.propose import apply
from premise_compare import compare_all
from . import account
from .history import HERE

REPORT = HERE / "finite.json"
CROSS = HERE / "finite_engines.json"


def source(a, name, before):
    req = a["calls"][a["uses"][name]]
    value, reason = apply(before, req["reply"])
    check(value and reason == "edited", "source unavailable")
    return value


def expanded(pair, points):
    if not pair:
        return None
    return {**pair, "pass_input": points[pair["control"]], "fail_input": points[pair["failure"]]}


def inspect(args, engine=None):
    trial, record, data = args
    if data["screened"]:
        return {}
    bench = campaign.task(trial, engine)
    job = bench.job
    inputs = domain(job.spec)
    original = source(record, "draft", job.legacy)
    n = data["n"]
    scans = {}
    done = {}
    for k, v in data["versions"].items():
        if k != "start" and record["paths"][k]["reason"] != "eligible":
            continue
        code = original if k == "start" else source(record, k + ".repair", original)
        check(digest(code) == v["code"], "program mismatch")
        key = digest(code)
        if key not in done:
            scan = compare_all(
                job,
                bench.spec_runner,
                code,
                None if k == "start" else original,
                authorized=True,
                engine=engine,
                details=True,
            )
            check(
                scan["status"] in ("bounded_match", "confirmed", "undetermined"),
                "inconsistent acceptance",
            )
            check(
                scan["counts"]["different"] == len(v["errors"])
                and scan["counts"]["unknown"] == len(v["unknown"])
                and scan["size"] == n
                and scan["order"] == digest(inputs),
                "different full scan",
            )
            captured = scan["readings"]
            check(digest([x["actual"] for x in captured]) == v["results"], "different output")
            check(digest([x["input"] for x in captured]) == digest(inputs), "different order")
            proof = scan.get("proof")
            if proof:
                i = list(map(encode, inputs)).index(encode(proof["repeat"]["input"]))
                check(i in v["errors"], "different observed error")
            check(
                (scan["status"] == "bounded_match")
                == (grading.status(k, data["versions"]) == "good"),
                "scan drift",
            )
            report = dict(
                program=key,
                readings=captured,
                status=scan["status"],
                counts=scan["counts"],
                proof=proof,
                digest=scan["digest"],
                condition=expanded(scan["condition"], inputs),
                check_cells=len(job.calls) * 2 + n * 4 + 6 * int(bool(proof)),
            )
            if k != "start":
                impact = scan["prior"]
                for item in ("fixed", "introduced", "persistent"):
                    check(
                        impact["counts"][item] == len(data["effects"][k][item]),
                        "different attribution",
                    )
                report["comparison"] = {
                    "condition": expanded(impact["condition"], inputs),
                    "example": impact.get("example"),
                    "counts": impact["counts"],
                    "diagnostic_cells": n * 4,
                }
            done[key] = report
        scans[k] = done[key]
    return scans


def recount(rows, scores, reports):
    total = defaultdict(Counter)
    distinct = set()
    replaced = set()
    cost = Counter()
    for row in rows:
        k = row["trial"]["key"]
        p = scores[k]
        r = reports[k]
        if not r:
            check(p["screened"], "missing full scan")
            continue
        checked = set()
        for a, res in r.items():
            if a != "start":
                replaced.add(res["program"])
            if res["program"] not in checked:
                checked.add(res["program"])
                cost["cells"] += res["check_cells"]
                cost["prior"] += res.get("comparison", {}).get("diagnostic_cells", 0)
                distinct.add(res["program"])
        for name in ("public", "fixed.local", "joint.local"):
            original = p["arms"][name]
            tab = total[name]
            tab["n"] += 1
            if original["action"] == "hold":
                tab["prior_hold"] += 1
                continue
            line = "start" if original["action"] == "keep" else name.split(".")[0]
            audit = r[line]
            tab["extra_cells"] += audit["check_cells"]
            tab["examined"] += 1
            tab[audit["status"]] += 1
            check(
                original["state"] == ("good" if audit["status"] == "bounded_match" else "miss"),
                "unexpected decision",
            )
    return {"paths": total, "programs": len(distinct), "replacements": len(replaced), "cost": cost}


def all_costs(rows, grid):
    a, b = previous.records()
    costs, attempts = account.receipts([("primary", a), ("extra", b), ("grid", rows)])
    earlier = parse_json(account.FILE.read_text("utf8"))["usage"]
    check(
        costs["primary"] == earlier["primary"]
        and costs["extra"] == earlier["extra"]
        and costs["grid"] == grid["summary"]["physical"]["all"],
        "mismatched bills",
    )
    check(
        costs["all"]["calls"] <= primary.CAP and costs["all"]["tokens"] <= primary.STOP,
        "total budget exceeded",
    )
    return dict(usage=costs, failures=attempts)


def run(create=False, engine=None, tables=False):
    rows = ledger.records()
    grid = parse_json(grading.OUTPUT.read_text("utf8"))
    check(grid["receipts"] == text_hash(ledger.RECEIPTS), "different receipts")
    scores = grid["details"]
    args = [(t, r, scores[t.key]) for t, r in zip(campaign.schedule(), rows, strict=True)]
    if tables:
        check(not create and not engine, "cannot recreate")
        result = parse_json(REPORT.read_text("utf8"))["scans"]
    else:
        if engine:
            scans = [inspect(a, engine) for a in args]
        else:
            with ThreadPoolExecutor(4) as pool:
                scans = list(pool.map(inspect, args))
        result = dict(zip([t.key for t, _, _ in args], scans, strict=True))
    data = dict(
        input=text_hash(grading.OUTPUT),
        scans=result,
        audit=recount(rows, scores, result),
        **all_costs(rows, grid)
    )
    publish_or_check(REPORT, data, create and not engine)
    if engine:
        units = data["audit"]["cost"]
        check(
            sum(engine.report()["counts"].values()) == units["cells"] + units["prior"],
            "unreconciled program runs",
        )
        publish_or_check(CROSS, {"report": digest(data), **engine.report()}, create)
        check(not engine.different, "cross-engine discrepancy")
    print("physical", data["usage"]["all"])
    print("complete comparisons", data["audit"])


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    p.add_argument("--cross", action="store_true")
    a = p.parse_args()
    if a.cross:
        from checks.engineering_v8 import browser
        from checks.green_review.engines import Engines

        with browser() as (_, v8):
            run(a.create, Engines(v8))
    else:
        run(a.create)
