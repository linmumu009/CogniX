"""Reconcile the published stage-11 material, without executing JS or consulting a model."""
from __future__ import annotations
from argparse import ArgumentParser
from dataclasses import replace
from itertools import product
from checks.eleven.campaign import ROOT, archive
from checks.eleven_guard.score import verify as guard
from checks.eleven_boundary.score import verify as boundary
from checks.eleven_witness.score import verify as witnesses
from checks.engineering.ledger import check, text_hash
from checks.tenth.sources import tree
from checks.tenth_review.account import publish
from deliberation.choice import POLICIES
from deliberation.loop import observed
from discovery.record import digest, load
from engineering.workspace import revision
from . import analysis, sensitivity, mechanism, transfer, supplement, ties, timing
from .audit import HERE
from .reader import render

MANIFEST = HERE / "checksums.json"


def inventory():
    files = [ROOT / "review_choice.py", *ROOT.glob("DELIBERATION*.md"), ROOT / "DELIBERATION.html"]
    files.extend((ROOT / "tests").glob("test_eleven*.py"))
    directories = [ROOT / "deliberation", ROOT / "challenge_agent", *HERE.parent.glob("eleven*")]
    for folder in directories:
        files.extend(
            p
            for p in folder.iterdir()
            if p != MANIFEST
            and p.is_file()
            and p.suffix in {".md", ".json", ".py", ".js", ".html", ".txt"}
        )
    return {p.relative_to(ROOT).as_posix(): text_hash(p) for p in sorted(files)}


def historical(previous=None):
    data = load(transfer.PATH) if previous is None else previous
    check(set(data["table"]) == set(transfer.TASKS), "different historical tasks")
    total = 0
    for h, group in data["table"].items():
        ticket, menu, other = transfer.fixture(h)
        check(menu == group["menu"] and other == group["checkpoints"], "unlicensed transfer")
        versions = group["grades"]
        for v in versions.values():
            check(v["ok"] == (not v["diff"] and v["original"]), "changed historical grade")
        expected = set(product(versions, ("single", "pool"), POLICIES))
        seen = set()
        source = revision(tree(h))
        for r in group["paths"]:
            opts = r["options"]
            first = opts[0]
            rest = sorted(set(versions) - {first})[:3] if r["group"] == "pool" else []
            key = (first, r["group"], r["arm"])
            check(key not in seen and opts == [first, *rest], "substituted initial proposal")
            seen.add(key)
            dec = r["decision"]
            check(
                dec["policy"] == r["arm"]
                and not dec["held"]
                and dec["budget"] == 3
                and dec["remaining"] == 3 - len(dec["steps"]) >= 0,
                "transfer policy or balance",
            )
            active = list(range(len(opts)))
            evidence = []
            for s in dec["steps"]:
                i = s["plan"]["index"]
                removed = [
                    j
                    for j, index in enumerate(opts)
                    if j in active and i in versions[index]["diff"]
                ]
                before = {
                    k: s[k]
                    for k in (
                        "plan",
                        "remaining",
                        "live",
                        "input",
                        "price",
                        "predictions",
                        "task",
                        "forecasts",
                    )
                }
                first_read, control, again = s["receipts"]
                check(
                    s["commitment"] == digest(before)
                    and s["live"] == active
                    and s["input"] == menu[i]
                    and s["withdrawn"] == removed
                    and s["retracted"] == bool(active and active[0] in removed)
                    and first_read == again
                    and first_read["source"] == control["source"] == source
                    and control["output"] == ticket.legacy[0]["output"],
                    "wrong historical counterexample",
                )
                evidence.append(dict(input=menu[i], output=first_read["output"]))
                active = [j for j in active if j not in removed]
                check(s["after"] == active, "failed to withdraw")
            choice = opts[active[0]] if active else None
            check(
                dec["chosen"] == choice and dec["live"] == active and dec["evidence"] == evidence,
                "wrong historical choice",
            )
            receipt = r["receipt"]
            if choice and r["arm"] == "decision":
                strong = replace(ticket, examples=ticket.examples + evidence)
                (event,) = receipt["events"]
                check(
                    receipt["submitted"]
                    and receipt["status"] == "submitted"
                    and h + "-" + receipt["version"] == choice
                    and receipt["binding"] == strong.binding()
                    and event["binding"] == digest([strong.binding(), source, receipt["version"]])
                    and event["mandatory"]
                    == [
                        dict(ok=True, observation=digest(observed(t["output"])))
                        for t in strong.tests
                    ],
                    "unverified transfer",
                )
            else:
                check(receipt is None, "unexpected transfer")
        check(expected == seen, "missing historical path")
        total += len(seen)
    check(transfer.summary(data["table"]) == data["summary"], "changed historical totals")
    return total


def validate(create=False):
    if not create:
        publish(MANIFEST, inventory())
    data = archive()
    main = analysis.summarize(data)
    publish(analysis.SUMMARY, main)
    print(
        "primary",
        main["account"]["operations"]["paths"],
        "physical requests",
        len(data["calls"]),
        flush=True,
    )
    publish(mechanism.PATH, mechanism.analyze())
    publish(sensitivity.PATH, sensitivity.analyze())
    elapsed = timing.verify()
    count = historical()
    print(
        "historical paths",
        count,
        "local timing pairs",
        sum(x["n"] for x in elapsed.values()),
        flush=True,
    )
    post = supplement.validate()
    stats = guard()
    publish(ties.PATH, ties.analyze())
    print(
        "supplemental",
        post["full_combined"]["n"] + post["missing_combined"]["n"],
        "guard starts",
        sum(g["n"] for g in stats.values()),
        flush=True,
    )
    wider = boundary()
    print("one-shot selections", sum(g["blocks"] for g in wider.values()) * 3, flush=True)
    followup = witnesses()
    print(
        "independent rule settings",
        len(followup),
        "prior and new questions",
        sum(v["seen"]["questions"] + v["unseen"]["questions"] for v in followup.values()),
        flush=True,
    )
    render()
    if create:
        publish(MANIFEST, inventory(), True)
    print("verified", len(inventory()), "published files")


if __name__ == "__main__":
    p = ArgumentParser()
    p.add_argument("--create", action="store_true")
    validate(p.parse_args().create)
