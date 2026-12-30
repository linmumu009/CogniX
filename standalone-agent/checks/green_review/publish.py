"""Generate or verify the offline scorecard and two tidy tables, without model calls."""
from __future__ import annotations

import argparse
import csv
from io import StringIO
from pathlib import Path

from checks.engineering.ledger import check, text_hash
from checks.responsibility.campaign import NEW, EXISTING
from checks.responsibility.grading import GRADES, costs, table
from checks.responsibility.ledger import RECEIPTS, records
from decision_agent.model import parse_json
from discovery.record import digest
from engineering.runner import Data, failures
from responsibility.agent import ARMS

from . import compatibility, local, portability, transfer
from .outcomes import PANELS, LENSES, POLICIES, cases, select, paid, reconcile
from .pathways import localization, pathways, review
from .source import HERE
from .statistics import gate, paired_subset, prevalence, repeatability

SUMMARY = HERE / "findings.json"
ATTEMPTS = HERE / "decisions.csv"
DRAWS = HERE / "screening.csv"


def read(path: Path) -> Data:
    return parse_json(path.read_text("utf8"))


def compare_observed(original: list[Data], data: list[Data]) -> None:
    """Every measured cell must agree, separately from the two offline combinations."""
    for s, x in zip(original, data, strict=True):
        scores = x["scores"]["formal"]
        check(s["key"] == x["key"] and set(scores) == set(POLICIES), "different trial or policy")
        check(s["arms"] == {a: scores[a] for a in ARMS}, "recomputation differs " + s["key"])


def inputs():
    rows = records()
    grade = read(GRADES)
    supplied = {
        k: read(mod.FILE)
        for k, mod in (
            ("compat", compatibility),
            ("local", local),
            ("portable", portability),
            ("reuse", transfer),
        )
    }
    for report in supplied.values():
        check(report["receipts"] == text_hash(RECEIPTS), "other receipts")
    check(supplied["portable"]["panel"] == text_hash(portability.PANEL), "other challenge panel")
    data = cases(rows, grade, supplied["compat"], supplied["portable"])
    compare_observed(table(rows, grade), data)
    return rows, data, supplied


def measurements(rows: list[Data], data: list[Data], reports: Data) -> Data:
    account = paid(rows)
    reconcile(data, account)
    check(
        account["total"]["requests"] == reports["compat"]["independent"]["requests"],
        "request mismatch",
    )
    results = {}
    panels = {}
    for panel in PANELS:
        lenses = {}
        for lens in LENSES:
            if panel == "historical" and lens == "additional":
                continue
            population = select(data, panel, lens)
            lenses[lens] = paired_subset(population)
            if lens == "formal":
                panels[panel] = population
        whole = panels[panel]
        results[panel] = {
            "scores": lenses,
            "path": pathways(whole),
            "local": localization(whole, reports["local"]),
            "repeatability": repeatability(whole),
        }
        if panel == EXISTING:
            results[panel]["mix"] = prevalence(whole)
    reuse = {}
    together = [x for rows_in_panel in panels.values() for x in rows_in_panel]
    for name in ("first", "generated"):
        pool = reports["reuse"][name]
        reuse[name] = {
            "all": transfer.summary(pool, together),
            "donors": len(pool["sources"]),
            "by_panel": {k: transfer.summary(pool, v) for k, v in panels.items()},
        }
    panel = read(portability.PANEL)
    extra = {
        name: portability.summarize(reports["portable"], panel, strict)
        for name, strict in (("all", False), ("broader", True))
    }
    return {
        "panels": results,
        "gate": gate(results[EXISTING]["scores"]["formal"]),
        "account": account,
        "reuse": reuse,
        "portability": extra,
    }


def attempts(data: list[Data]) -> list[Data]:
    records = []
    for panel in PANELS:
        for x in select(data, panel, "formal"):
            w = review(x)
            for arm in ARMS:
                tr = x["row"]["trial"]
                r = x["row"]["arms"][arm]
                broader = x["scores"]["broader"][arm]
                extra = x["scores"]["additional"][arm]
                records.append(
                    {
                        **{k: tr[k] for k in ("key", "wave", "panel", "project", "name", "start")},
                        "fixed_first_in_schedule": int(tr["early"]),
                        "initial": x["start_revision"],
                        "arm": arm,
                        "outcome": r["outcome"],
                        "final": r["final"],
                        **x["arms"][arm],
                        "entry_broader": int(x["strict"]),
                        "initial_prior_failed": len(x["checks"]["initial"]["prior"]),
                        "final_prior_failed": len(x["checks"][arm]["prior"]),
                        "initial_extra_failed": len(x["checks"]["initial"]["extra"]),
                        "final_extra_failed": len(x["checks"][arm]["extra"]),
                        "clean_broader": broader["clean"] if x["strict"] else "",
                        "clean_additional": extra["clean"]
                        if x["strict"] and panel != "historical"
                        else "",
                        **{("design_" + k): v if arm == "discover" else "" for k, v in w.items()},
                    }
                )
    return sorted(records, key=lambda d: d["key"])


def draws(rows: list[Data]) -> list[Data]:
    return [
        {
            "key": r["trial"]["key"],
            "wave": r["trial"]["wave"],
            "name": r["trial"]["name"],
            "project": r["trial"]["project"],
            "revision": r.get("candidate", ""),
            "admitted": int(bool(r["arms"])),
            "exclusion": r.get("not_admitted", ""),
            "response": r["calls"][0]["reply"].get("error", ""),
            "failed_tests": len(failures(r.get("screening", {}))),
            "elapsed_us": r["times"]["initial"],
            **costs([r["calls"][0]]),
        }
        for r in rows
        if r["trial"]["panel"] == NEW
    ]


def csv_text(lines: list[Data]) -> str:
    out = StringIO()
    check(lines, "empty table")
    table = csv.DictWriter(out, fieldnames=list(lines[0]), lineterminator="\n")
    table.writeheader()
    for row in lines:
        check(set(row) == set(lines[0]), "missing column")
        for v in row.values():
            if isinstance(v, str):
                check(
                    not v.lstrip().startswith(("=", "+", "-", "@"))
                    and "\n" not in v
                    and "\r" not in v,
                    "unsafe CSV field",
                )
        table.writerow(row)
    return out.getvalue()


def publish_text(file: Path, content: str, create: bool) -> None:
    if create:
        with file.open("x", encoding="utf8", newline="\n") as fp:
            fp.write(content)
    check(file.read_text("utf8") == content, "content drift " + file.name)


def run(create=False):
    rows, data, supplied = inputs()
    metrics = measurements(rows, data, supplied)
    a, b = csv_text(attempts(data)), csv_text(draws(rows))
    summary = {
        "files": {
            f.name: text_hash(f)
            for f in (
                RECEIPTS,
                GRADES,
                compatibility.FILE,
                transfer.FILE,
                local.FILE,
                portability.FILE,
            )
        },
        "tables": {ATTEMPTS.name: digest(a), DRAWS.name: digest(b)},
        **metrics,
    }
    publish_text(ATTEMPTS, a, create)
    publish_text(DRAWS, b, create)
    compatibility.publish_or_check(SUMMARY, summary, create)
    for k, v in metrics["panels"].items():
        for l, subset in v["scores"].items():
            print(k, l, subset["n"], {a: t["clean"] for a, t in subset.get("totals", {}).items()})
    print(metrics["gate"])
    print(metrics["account"]["total"])


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    run(p.parse_args().create)
