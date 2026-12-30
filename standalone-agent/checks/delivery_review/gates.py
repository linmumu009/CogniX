"""Hold actual edits fixed to isolate the contribution of post-repair acceptance checks."""
from __future__ import annotations
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from checks.engineering.ledger import check, text_hash
from checks.engineering_review.review import independent_lines
from checks.responsibility import corpus, ledger as primary, grading as original
from checks.green_review.independent import command, backed_out, reconstruct
from checks.green_review.compatibility import publish_or_check
from checks.lineage import grading as second, ledger as sample, calibration, tickets, runtime
from decision_agent.model import parse_json
from discovery.record import digest
from engineering.runner import failures
from engineering.workspace import revision
from responsibility.lab import Lab

HERE = Path(__file__).resolve().parent
PRIMARY = HERE / "first.json"
HISTORY = HERE / "second.json"
VM = HERE / "engines.json"


def cohorts(later):
    rows = (sample if later else primary).records()
    file = (second if later else original).GRADES
    grades = parse_json(file.read_text("utf8"))["blocks"]
    check(
        all(
            g["key"] == r["trial"]["key"] and g["receipt"] == digest(r)
            for r, g in zip(rows, grades, strict=True)
        ),
        "changed input",
    )
    return [(r, g) for r, g in zip(rows, grades, strict=True) if r["arms"]]


def candidates(r, initial, ticket):
    # Include every attempted edit that passed public acceptance, even if it was withheld.
    # Deduplicate by content within each starting block, not across different proposals.
    pool = {}
    for arm, state in r["arms"].items():
        for i, x in enumerate(state["attempts"]):
            if "invalid" in x or failures(x["public"]):
                continue
            check(set(x["public"]) == set(ticket.public), "missing visible check")
            if x["kind"] == "model":
                f = independent_lines(initial, command(r, arm, "repair"))
            else:
                check(x["kind"] == "revert", "unexpected edit")
                f = backed_out(ticket.base, initial, x["hunk"])
            rev = revision(f)
            check(rev == x["revision"] and f != initial, "not a change")
            _, origins = pool.setdefault(rev, (f, []))
            origins.append(
                {"arm": arm, "index": i, "kind": x["kind"], "released": rev == state["final"]}
            )
    return pool


def admitted(r):
    return [
        p
        for turn in r["arms"]["discover"]["investigations"]
        for p, v in zip(turn["experiments"], turn["results"], strict=True)
        if v["status"] in ("witness", "clear")
    ]


def gate(statuses):
    if not statuses:
        return "untested"
    if "witness" in statuses:
        return "witness"
    return "allow" if all(s == "clear" for s in statuses) else "unresolved"


def measure(pair, later, engine=None):
    r, g = pair
    tr = r["trial"]
    name = tr["name"]
    if engine:
        engine.stage = "held-edits"
        engine.key = tr["key"]
    if later:
        lab = runtime.lab(engine)
        ticket = tickets.get(name)
        initial = second.independent(r)["initial"]
        judge = calibration.evaluate
    else:
        lab = engine.lab() if engine else Lab()
        ticket = corpus.get(name)
        initial = reconstruct(r)["initial"]
        judge = original.judge
    probes = admitted(r)
    result = {
        **{k: tr[k] for k in ("key", "panel", "name", "start", "project")},
        "before": g["initial"]["pass"],
        "alarms": {a: s["alert"] for a, s in r["arms"].items()},
        "guards": [digest(p) for p in probes],
        "edits": [],
        "delivered": {a: s["outcome"] != "hold" and g[a]["pass"] for a, s in r["arms"].items()},
        "post": {},
    }
    check(len(probes) <= 4, "too many probes")
    for rev, (f, origins) in candidates(r, initial, ticket).items():
        grade = judge(name, f, lab.tests)
        check(not grade["public"], "accepted edit no longer green")
        change = ticket.change(f)
        checks = []
        for i in range(0, len(probes), 3):
            checks.extend(lab.study(change, probes[i : i + 3]))
        outcome = gate([s["status"] for s in checks])
        record = {
            "revision": rev,
            "origin": origins,
            "score": grade,
            "disposition": outcome,
            "verified": checks,
        }
        for u in origins:
            a = u["arm"]
            attempt = r["arms"][a]["attempts"][u["index"]]
            if u["released"]:
                check(grade == g[a], "different grade for released edit")
            if a == "discover":
                check(digest(attempt["again"]) == digest(checks), "check differs from original")
                check((outcome == "allow") == u["released"], "different acceptance")
            if a == "fixed":
                check((not grade["fixed"]) == u["released"], "fixed decision changed")
        result["edits"].append(record)
    for arm in ("fixed", "discover"):
        # Deduplication across arms can change the order of edits in the pool.
        first = min(
            (
                (o["index"], e["revision"], e["score"]["pass"])
                for e in result["edits"]
                for o in e["origin"]
                if o["arm"] == arm
            ),
            default=None,
        )
        if first is not None:
            result["post"][arm] = {
                "revision": first[1],
                "first_green": first[2],
                "as_run": result["delivered"][arm],
            }
    return result


def panel_totals(blocks):
    counts = Counter()
    after = {a: Counter() for a in ("discover", "fixed")}
    by_source = {a: Counter() for a in ("any", "reading", "short", "external_only")}
    for b in blocks:
        counts["blocks"] += 1
        if b["edits"]:
            counts["has_edit"] += 1
        for a in after:
            x = b["post"].get(a)
            actual = b["delivered"][a]
            first = x["first_green"] if x else actual
            after[a].update(
                actual=int(actual),
                first_green=int(first),
                gain=int(actual and not first),
                loss=int(first and not actual),
            )
        for e in b["edits"]:
            counts["occurrences"] += len(e["origin"])
            counts["unique_in_block"] += 1
            origins = {o["arm"] for o in e["origin"]}
            outcome = e["disposition"]
            good = e["score"]["pass"]
            bad = not good
            veto = outcome in ("witness", "unresolved")
            fixed = bool(e["score"]["fixed"])
            for name, c in by_source.items():
                if name == "external_only":
                    if "discover" in origins:
                        continue
                elif name != "any" and name not in origins:
                    continue
                c.update(
                    n=1,
                    good=int(good),
                    bad=int(bad),
                    allow_good=int(good and not veto),
                    stop_bad=int(bad and veto),
                    veto_good=int(good and veto),
                    miss_bad=int(bad and not veto),
                    untested=int(outcome == "untested"),
                    unresolved=int(outcome == "unresolved"),
                    repeat_bad=int(bad and outcome == "witness"),
                    repeat_good=int(good and outcome == "witness"),
                    fixed_stop=int(fixed),
                    extra_stop=int(bad and not fixed and veto),
                    hidden_bad=int(bool(e["score"]["hidden"])),
                )
                check(not (fixed and good), "cannot claim a fixed veto of common-good")
    return {
        "counts": dict(counts),
        "after": {k: dict(v) for k, v in after.items()},
        "edits": {k: dict(v) for k, v in by_source.items()},
    }


def run(later=False, engine=None, create=False):
    pairs = cohorts(later)
    if engine:
        blocks = [measure(pair, later, engine) for pair in pairs]
    else:
        with ThreadPoolExecutor(4) as pool:
            blocks = list(pool.map(lambda x: measure(x, later), pairs))
    summary = {
        p: panel_totals([x for x in blocks if x["panel"] == p])
        for p in sorted({b["panel"] for b in blocks})
    }
    out = {
        "grades": text_hash((second if later else original).GRADES),
        "summary": summary,
        "blocks": blocks,
    }
    publish_or_check(HISTORY if later else PRIMARY, out, create)
    for k, s in summary.items():
        print(k, s["counts"], s["after"], s["edits"]["any"])
    return out


def both(create=False):
    from checks.green_review.engines import Engines
    from checks.engineering_v8 import browser

    with browser() as (version, v8):
        ob = Engines(v8)
        for later in (False, True):
            run(later, ob)
        print("browser", version, ob.report()["counts"], len(ob.different))
        publish_or_check(
            VM, {"first": text_hash(PRIMARY), "second": text_hash(HISTORY), **ob.report()}, create
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--create", action="store_true")
    parser.add_argument("--later", action="store_true")
    parser.add_argument("--browser", action="store_true")
    args = parser.parse_args()
    if args.browser:
        both(args.create)
    else:
        run(args.later, create=args.create)
