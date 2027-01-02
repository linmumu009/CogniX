"""Rebuild the small offline results reader, with no file contents or model text."""
from __future__ import annotations

import argparse
from discovery.record import digest, encode, load
from .analysis import ANALYSIS
from .authority_check import CHECKS
from .budget import AUDIT
from .campaign import RECORDS
from .input_replay import REPORT as INPUTS
from .contract import CAP, HERE, MODELS, T, check

PAGE = HERE / "RESULTS.html"
TAG = '<script id="figures" type="application/json">'


def payload():
    data, archive, replay, budget = (load(x) for x in (ANALYSIS, RECORDS, CHECKS, AUDIT))
    check(
        data["archive"] == digest(archive)
        and replay["shadow"] == data["shadow"]
        and budget["analysis"] == digest(data),
        "published measurements changed",
    )
    phases = {}
    for group in archive["records"]:
        shared = group["shared"]["calls"] if group["shared"] else []
        for row in group["rows"]:
            phases[row["id"]] = [
                [
                    c["phase"],
                    c["limit"],
                    c["reply"].get("output"),
                    c["reply"].get("reasoning"),
                    c["issue"],
                ]
                for c in [*shared, *row["calls"]]
            ]
    veto = {x["id"]: x for x in replay["rows"]}
    inputs = load(INPUTS)
    check(
        inputs["analysis"] == digest(data) and inputs["inspection"] == digest(replay),
        "input replay changed",
    )
    diagnostic = {r["id"]: r for r in inputs["deliveries"]}
    rows = []
    for r in data["rows"]:
        if r["panel"] == "k":
            continue
        c = r["cost"]
        x = {
            k: r[k]
            for k in ("task", "rep", "arm", "repo", "reason", "op", "delivery_task", "wrong_edit")
        }
        x.update(
            mid=MODELS.index(r["model"]),
            uid=r["id"][:9],
            calls=c["requests"],
            tokens=c["tokens"],
            unknown=c["unknown"]["tokens"],
            elapsed=round(c["elapsed_us"] / 1e6, 2),
            traces=phases[r["id"]],
            result=(
                "ok"
                if r["accepted"]
                else "ask"
                if r["correct_ask"]
                else "bad"
                if r["wrong"]
                else "cap"
                if r["reason"] == "length"
                else "stop"
            ),
        )
        if r["panel"] == "a":
            x["extra"] = len(r["extra_errors"]) if r["op"] == "submit" else None
        else:
            obs = r["observation"]
            x.update(
                first=r["first_distinct"],
                prefix=r["prefix"],
                queries=obs["queries"],
                valid=obs["valid"],
                hits=obs["hits"],
                splits=obs["splits"],
                later=obs["later_queries"],
            )
            if r["id"] in veto:
                check(r["op"] == "submit", "wrong replay target")
                v = veto[r["id"]]
                if r["delivery_task"]:
                    probe = diagnostic[r["id"]]
                    x["corrected"] = len(probe["reencoded_mismatches"])
                    x["extra_points"] = probe["points"]
                x.update(
                    points=[v[k]["points"] for k in ("model", "fixed")],
                    disagreement=[
                        [v[k]["selected"], v[k]["any_source"]] for k in ("model", "fixed")
                    ],
                )
        rows.append(x)
    check(len(rows) == len({r["uid"] for r in rows}) == 168, "visible row ids")
    return dict(
        requests=data["physical"]["requests"],
        cap=CAP,
        output=T,
        tokens=data["physical"]["tokens"],
        unknown=data["physical"]["unknown"]["tokens"],
        seconds=round(data["wall_seconds"]),
        models=MODELS,
        rows=rows,
        anchors=[data["panels"]["k"]["models"][m]["K"]["accepted"] for m in MODELS],
        source=digest(data),
    )


def attach(html, data):
    head, sep, rest = html.partition(TAG)
    _, end, tail = rest.partition("</script>")
    check(sep and end and TAG not in rest, "ambiguous embedded data")
    return head + sep + encode(data).replace("<", r"\u003c") + end + tail


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    before = PAGE.read_text("utf-8")
    report = payload()
    after = attach(before, report)
    if before != after and args.write:
        PAGE.write_text(after, encoding="utf-8", newline="\n")
    check(PAGE.read_text("utf-8") == after, "view out of date")
    print(PAGE.name, len(report["rows"]), "main paths", report["source"])
