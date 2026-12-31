"""Did agents lack the source, or continue searching after seeing the upstream edit locations?
First request only. This is a diagnostic, never part of the agent, task, or success criterion.
"""
from __future__ import annotations
from collections import Counter
from difflib import SequenceMatcher
from functools import lru_cache
import re
from checks.engineering.ledger import check
from checks.tenth.sources import tree
from checks.tenth.tickets import steps
from comparison.wire import encode
from discovery.record import digest
from integrated_agent.navigation import Index
from .account import records
from .paired import NAMES


def locations(files, fixed):
    # Each replaced/deleted hunk is located if at least one old line is shown.
    # For insertion-only hunks, either of the adjacent old lines counts.
    for n, source in files.items():
        if source == fixed[n]:
            continue
        before = source.splitlines()
        after = fixed[n].splitlines()
        for op, i, j, _, _ in SequenceMatcher(None, before, after, autojunk=False).get_opcodes():
            if op != "equal":
                indices = range(i, j) if i != j else range(max(0, i - 1), min(len(before), i + 1))
                yield {(n, k + 1) for k in indices}


@lru_cache(maxsize=16)
def source(h):
    old = tree(h)
    idx = Index(old, steps(h)[0].text)
    hunks = list(locations(old, tree(h, True)))
    check(hunks and all(hunks), "empty edit location")
    return idx, hunks


def lines(idx, window):
    # Validate that the view contains the exact line of the correct original file.
    n = None
    for row in window.split("\n"):
        if match := re.fullmatch(r"(\d+) .+ \(\d+ lines\)", row):
            n = idx.names[int(match[1]) - 1]
            check(idx.label(n) == row, "file header mismatch")
        elif match := re.fullmatch(r"(\d+)\|(.*)", row):
            i = int(match[1])
            check(n is not None and idx.files[n].splitlines()[i - 1] == match[2], "line mismatch")
            yield n, i


@lru_cache(maxsize=512)
def receipt(h, ids=(), start=None, query="", inline=False):
    idx, _ = source(h)
    text = idx.view(ids, start, query)
    if not inline and len(encode(dict(status="read", source=text)).encode()) > 8500:
        text = text[:1600].rsplit("\n", 1)[0] + "\n[request a narrower page]"
    return digest(dict(status="read", source=text)), set(lines(idx, text))


def analyze_one(row):
    t = row["trial"]
    h = t["h"]
    s = row["stages"][0]
    _, hunks = source(h)
    marked = set(receipt(h, inline=True)[1]) if t["opening"] else set()
    initial = set(marked)
    count = len(marked)
    reads = searches = after = 0
    proposed = False
    for a, who in zip(s["actions"], s["model_actions"], strict=True):
        p = a["plan"]
        if p.get("op") == "apply":
            proposed = True
            break
        if a["status"] not in ("read", "search"):
            continue
        if who and all(marked & m for m in hunks):
            after += 1
        if a["status"] == "search":
            searches += 1
            continue
        sig, seen = receipt(h, tuple(p.get("files", [])), p.get("start"), p.get("query", ""))
        check(a["response"] == sig, "read receipt mismatch")
        if not who:
            initial.update(seen)
        count += len(seen)
        marked.update(seen)
        reads += 1
    return dict(
        arm=t["arm"],
        block=t["block"],
        staged=len(steps(h)) > 1,
        hunks=len(hunks),
        initial_hits=sum(bool(initial & m) for m in hunks),
        final_hits=sum(bool(marked & m) for m in hunks),
        shown=count,
        repeat=count - len(marked),
        reads=reads,
        searches=searches,
        after=after,
        proposed=proposed,
        error=s["error"],
    )


def counts(batch):
    results = Counter()
    for x in batch:
        seen = x["final_hits"] == x["hunks"]
        results.update(
            {
                "n": 1,
                "initial_all": int(x["initial_hits"] == x["hunks"]),
                "seen_all": int(seen),
                "no_edit": int(not x["proposed"]),
                "no_edit_seen_all": int(not x["proposed"] and seen),
                "lookups_after_all": x["after"],
                "shown": x["shown"],
                "repeat": x["repeat"],
            }
        )
    return dict(results)


def report():
    rows = {r["trial"]["key"]: analyze_one(r) for r in records()}
    totals = {
        group: {
            arm: counts(
                x
                for x in rows.values()
                if x["arm"] == arm and x["block"] <= limit and (not single or not x["staged"])
            )
            for arm in NAMES
        }
        for group, limit, single in [
            ("primary", 32, False),
            ("single_request", 32, True),
            ("all", 40, False),
        ]
    }
    return dict(totals=totals, rows=rows)
