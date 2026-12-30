"""Recover copies from recorded line intervals without the controller or original patcher."""
from __future__ import annotations

from collections import Counter
from checks.engineering.ledger import check
from checks.engineering_review.review import independent_lines
from checks.responsibility.corpus import get
from checks.responsibility.variants import paired
from checks.responsibility.campaign import NEW
from engineering.runner import Data
from engineering.workspace import revision
from responsibility.lab import Files
from discovery.record import digest


def backed_out(old: Files, initial: Files, h: Data) -> Files:
    i, j = h["current"]
    a, b = h["base"]
    name = h["name"]
    source = initial[name].splitlines(keepends=True)
    before = old[name].splitlines(keepends=True)
    check(0 <= a <= b <= len(before) and 0 <= i <= j <= len(source), "out-of-range hunk")
    return {**initial, name: "".join(source[:i] + before[a:b] + source[j:])}


def command(row: Data, arm: str, kind: str) -> Data:
    calls = [a for a in row["calls"] if a["arm"] == arm and a["purpose"] == kind]
    check(len(calls) == 1, "missing or duplicate model proposal")
    return calls[0]["reply"]["plan"]


def reconstruct(row: Data) -> dict[str, Files]:
    tr = row["trial"]
    t = get(tr["name"])
    if tr["panel"] == NEW:
        if "candidate" not in row:
            check(not row["arms"] and "not_admitted" in row, "lost sample")
            return {}
        initial = independent_lines(t.base, command(row, "initial", "generate"))
        check(revision(initial) == row["candidate"], "different generated copy")
    else:
        initial = paired(tr["name"], tr["start"] == "fault")
    if not row["arms"]:
        check("not_admitted" in row and tr["panel"] == NEW, "missing treatment")
        return {"candidate": initial}
    check(revision(initial) == row["initial"], "incorrect matched change")
    out = {"initial": initial}
    for arm, r in row["arms"].items():
        check(
            r["initial"] == row["initial"] and r["binding"] == row["binding"], "unmatched receipt"
        )
        check(
            set(r["public"].values()) == {"pass"} and set(r["public"]) == set(t.public),
            "entry was not green",
        )
        last = initial
        for edit in r["attempts"]:
            if "invalid" in edit:
                check(
                    edit["kind"] == "model" and r["outcome"] == "hold", "malformed accepted change"
                )
                continue
            if edit["kind"] == "revert":
                last = backed_out(t.base, initial, edit["hunk"])
            else:
                last = independent_lines(initial, command(row, arm, "repair"))
            check(revision(last) == edit["revision"], "different repair")
        final = last if r["outcome"] in ("model", "revert") else initial
        check(revision(final) == r["final"], "unconfirmed disposition")
        out[arm] = final
    return out


def audit(rows: list[Data]) -> Data:
    seen = set()
    variants = set()
    attempts = Counter()
    matched = 0
    coalesced = []
    for r in rows:
        tr = r["trial"]
        for x in r["calls"]:
            d = x["debit"]
            key = (d["run"], d["stage"], d["turn"])
            check(d["run"] == tr["key"] and key not in seen, "duplicate paid identifier")
            seen.add(key)
            attempts[x["arm"] + "." + x["purpose"]] += 1
        work = reconstruct(r)
        variants.update(revision(files) for files in work.values())
        if not r["arms"]:
            continue
        matched += 1
        check(set(work) == {"initial", "public", "discover", "fixed", "reading"}, "missing version")
        check(work["initial"] == work["public"], "public treatment modified a green patch")
        for a, info in r["arms"].items():
            check(info["alert"] == (info["outcome"] != "keep"), "inconsistent decision")
            if info["outcome"] in ("model", "revert"):
                final = info["attempts"][-1]
                check(final["kind"] == info["outcome"], "wrong action")
                check(
                    set(final["public"]) == set(get(tr["name"]).public)
                    and set(final["public"].values()) == {"pass"},
                    "public weakened",
                )
                if a == "fixed":
                    check(
                        len(final["fixed"]) == 4 and set(final["fixed"].values()) == {"pass"},
                        "fixed weakened",
                    )
                if a == "discover":
                    expected = [
                        x["probe"]
                        for turn in info["investigations"]
                        for x in turn["results"]
                        if x["status"] in ("clear", "witness")
                    ]
                    check(
                        expected == [x["probe"] for x in final["again"]]
                        and all(x["status"] == "clear" for x in final["again"]),
                        "probes lost",
                    )
            if a != "discover":
                continue
            for rnd in info["investigations"]:
                for exp, ref in zip(rnd["experiments"], rnd["results"], strict=True):
                    check(
                        ref["binding"] == r["binding"] and digest(exp) == ref["probe"],
                        "stale experiment",
                    )
                    if ref["status"] == "witness":
                        check(
                            digest(ref["repeated"]) == digest(ref["observations"]),
                            "unrepeated witness",
                        )
        coalesced.append([tr["key"], [revision(work[a]) for a in sorted(work)]])
    return {
        "admitted": matched,
        "requests": len(seen),
        "keys": digest(sorted(seen)),
        "by_purpose": dict(attempts),
        "distinct_revisions": len(variants),
        "versions": digest(coalesced),
    }
