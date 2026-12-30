"""Post hoc decomposition of observed execution costs. Never changes or rejudges an attempt."""

from __future__ import annotations

import argparse
import csv
import io
import re
from collections import Counter
from statistics import median
from typing import Sequence

from decision_agent.model import parse_json
from discovery.record import digest
from engineering.agent import decide
from engineering.runner import Data
from engineering.workspace import TOOL_LIMIT, view
from checks.engineering.origins import snapshot
from checks.engineering.analysis import ARMS
from checks.engineering.audit import basic, records
from checks.engineering.design import FAMILY, RECEIPTS, SUMMARY
from checks.engineering.ledger import check, write_json, text_hash, locked
from checks.engineering_review.review import RESULT

DEST = RESULT.parent / "diagnosis.json"
SHEET = RESULT.parent / "attempts.csv"


def decisions() -> int:
    statuses = (
        "initial",
        "read",
        "unknown",
        "absent",
        "written",
        "failed",
        "rejected",
        "needs_full_verification",
        "submitted",
    )
    n = 0
    for status in statuses:
        for left in range(1, TOOL_LIMIT + 1):
            for seen in (True, False):
                check(
                    decide(status, seen, left)["choice"] == basic(status, seen, left),
                    "fixed policy differs",
                )
                n += 1
    return n


def requests(rows: list[Data], extra: list[Data]) -> list[Data]:
    out = []
    for row, review in zip(rows, extra, strict=True):
        trial = row["trial"]
        check(trial["key"] == review["key"], "wrong trial")
        matches = {(c["stage"], c["at"]): c for c in review["calls"]}
        for stage in row["stages"]:
            for c in stage["calls"]:
                d = c["debit"]
                role = matches.pop((stage["stage"], c["at"]))
                r = c["reply"]
                out.append(
                    {
                        "arm": trial["arm"],
                        "key": trial["key"],
                        "sample": trial["block"],
                        "stage": stage["stage"],
                        "repeat": trial["repeat"],
                        "work": d["work"],
                        "context": d["context"],
                        "chars": d["chars"],
                        "request": d["request"],
                        "action": digest(r["plan"]) if "plan" in r else None,
                        "kind": role["kind"],
                        "exact": role["exact"],
                        "total": r.get("total_tokens"),
                        "in": r.get("input_tokens"),
                        "out": r.get("output_tokens"),
                        "service_ms": r.get("ms"),
                        "bridge_us": c["us"],
                    }
                )
        check(not matches, "unused action")
    return out


def same_work(calls: list[Data], arm: str) -> Data:
    """Match on the WHOLE work payload, not on filename, answer or input length."""

    def by_key(client: str) -> dict[tuple[int, int, str], Data]:
        result = {}
        for c in calls:
            if c["arm"] != client or c["repeat"] or c["in"] is None:
                continue
            key = (c["sample"], c["stage"], c["work"])
            check(key not in result, "ambiguous work input")
            result[key] = c
        return result

    native, plain = by_key(arm), by_key("plain")
    pairs = [(a, plain[k]) for k, a in native.items() if k in plain]
    gaps = Counter(a["in"] - b["in"] for a, b in pairs)
    identical = [(a, b) for a, b in pairs if a["request"] == b["request"]]
    patches = [(a, b) for a, b in identical if a["kind"] == "patch" and b["kind"] == "patch"]
    outdiff = [abs(a["out"] - b["out"]) for a, b in patches if None not in (a["out"], b["out"])]
    return {
        "matched": len(pairs),
        "available": len(native),
        "input_gaps": {str(k): v for k, v in sorted(gaps.items())},
        "same_full_request": len(identical),
        "both_patch": len(patches),
        "same_patch": sum(a["action"] == b["action"] for a, b in patches),
        "median_abs_output_gap": median(outdiff) if outdiff else None,
        "input_only_sum": sum(a["in"] - b["in"] for a, b in pairs),
        "contexts": len({c["context"] for c in calls if c["arm"] == arm}),
        "chars": sorted({c["chars"] for c in calls if c["arm"] == arm}),
    }


def first_view(row: Data) -> Data | None:
    """The first sample which could use the file, whether it proposed a patch or not."""
    s = row["stages"][0]
    for c in s["calls"]:
        if row["trial"]["inline"] or any(e["status"] == "read" for e in s["events"][: c["at"]]):
            return c
    return None


def variability(trials: list[Data], source: list[Data], control: str) -> Data:
    """Anchor before the first decision with source, never on the chosen answer."""
    index = {row["trial"]["key"]: first_view(row) for row in source}
    first = {(r["name"], r["inline"], r["arm"]): r for r in trials if not r["repeat"]}
    pairs = []
    for b in trials:
        if b["arm"] != control or b["repeat"] != (control != "plain"):
            continue
        a = first[b["name"], b["inline"], "independent" if control == "plain" else control]
        x, y = index[a["key"]], index[b["key"]]
        item: Data = {"a": a["key"], "b": b["key"], "same": False}
        if x and y and x["debit"]["request"] == y["debit"]["request"]:
            m, n = x["reply"], y["reply"]
            both = "plan" in m and "plan" in n
            out = m.get("output_tokens"), n.get("output_tokens")
            item.update(
                same=True,
                both_commands=both,
                same_command=both and digest(m["plan"]) == digest(n["plan"]),
                gap=abs(out[0] - out[1]) if None not in out else None,
                gap_us=abs(x["us"] - y["us"]),
                first_change=a["parts"][0]["first"] != b["parts"][0]["first"],
                stage_change=a["parts"][0]["pass"] != b["parts"][0]["pass"],
                task_change=a["pass"] != b["pass"],
            )
        pairs.append(item)
    matched = [p for p in pairs if p["same"]]
    return {
        "pairs": pairs,
        "matched": len(matched),
        **{
            key: sum(p[key] for p in matched)
            for key in (
                "both_commands",
                "same_command",
                "first_change",
                "stage_change",
                "task_change",
            )
        },
        **{
            "median_abs_" + key: median(values)
            if (values := [p[key] for p in matched if p[key] is not None])
            else None
            for key in ("gap", "gap_us")
        },
    }


def rates(matches: Data) -> dict[str, int | None]:
    # Extrapolate only for stable, repeatedly observed differences. This is
    # an accounting scenario, never a measurement on unmatched requests.
    table: dict[str, int | None] = {"independent": 0, "plain": 0}
    for k in ARMS[1:-1]:
        m = matches[k]
        table[k] = (
            int(next(iter(m["input_gaps"])))
            if m["contexts"] == 1 and len(m["input_gaps"]) == 1 and m["matched"] >= 2
            else None
        )
    return table


def accounting(trials: list[Data], calls: list[Data], unit: int | None) -> Data:
    keys = {r["key"] for r in trials}
    current = [c for c in calls if c["key"] in keys]
    retained = [c for c in current if not c["exact"]]
    n = len(current)
    wall = sum(r["elapsed_us"] for r in trials)
    request = sum(c["bridge_us"] for c in current)
    tool = sum(r["tool_us"] for r in trials)
    svc = sum(c["service_ms"] or 0 for c in current) * 1000

    def total(items: Sequence[Data], k: str) -> int:
        return sum(c[k] or 0 for c in items)

    unknown = sum(None in (c["in"], c["out"], c["total"]) for c in current)
    estimate = None
    exact = total(current, "total") - total(retained, "total")
    if unit is not None and not unknown and all(c["total"] == c["in"] + c["out"] for c in current):
        overhead = unit * len(retained)
        estimate = {
            "exact_commands": exact,
            "remaining_preamble": overhead,
            "remaining_work_input": total(retained, "in") - overhead,
            "remaining_output": total(retained, "out"),
        }
        check(sum(estimate.values()) == total(current, "total"), "double counted tokens")
    return {
        "n": len(trials),
        "pass": sum(r["pass"] for r in trials),
        "requests": n,
        "exact_requests": n - len(retained),
        "exact_tokens": exact,
        "retained": len(retained),
        "known_tokens": total(current, "total"),
        "unknown_usage": unknown,
        "input": total(current, "in"),
        "output": total(current, "out"),
        "estimate": estimate,
        "ms_missing": sum(c["service_ms"] is None for c in current),
        "timing_us": {
            "total": wall,
            "service": svc,
            "connector": request - svc,
            "workspace": tool,
            "remaining": wall - request - tool,
        },
        "calls": dict(Counter(c["kind"] for c in current)),
        "exact_calls": dict(Counter(c["kind"] for c in current if c["exact"])),
        "public_without_verified": sum(r["public"] and not r["verified"] for r in trials),
        "compatibility_flags": sum(r["compatible"] is False for r in trials if r["pass"]),
        "qualified_with_compatibility": sum(r["pass"] and r["compatible"] for r in trials),
    }


def sensitivity(rows: list[Data], other: str) -> Data:
    left = {r["block"]: r for r in rows if r["arm"] == "independent"}
    paired = [(left[r["block"]], r) for r in rows if r["arm"] == other]
    jointly = [(a, b) for a, b in paired if a["pass"] and b["pass"]]
    data: Data = {"n": len(paired), "common_pass": len(jointly)}
    for k in ("requests", "total_tokens", "elapsed_us", "commands"):
        margins = [b[k] - a[k] for a, b in jointly]
        data[k] = {
            "lower": sum(d > 0 for d in margins),
            "higher": sum(d < 0 for d in margins),
            "equal": margins.count(0),
            "shared_success_difference": sum(margins),
            "median_difference": median(margins) if margins else None,
        }
    # Both starts for each job are kept or removed together.
    exclusions = {}
    for name in FAMILY:
        rest = [(a, b) for a, b in paired if a["name"] != name]
        exclusions[name] = {
            "pass_gap": sum(a["pass"] - b["pass"] for a, b in rest),
            "requests_saved": sum(b["requests"] - a["requests"] for a, b in rest),
            "tokens_saved": sum(b["total_tokens"] - a["total_tokens"] for a, b in rest),
            "missing": sum(r.get("unmetered", 0) for pair in rest for r in pair),
        }
    data["excluding_one_task"] = exclusions
    return data


def next_page(visible: str) -> Data | None:
    """Use only the first displayed omission marker and its file header."""
    ident = None
    for line in visible.splitlines():
        title = re.fullmatch(r"(\d+) [a-z.-]+ \(\d+ lines\)", line)
        if title:
            ident = int(title[1])
        gap = re.fullmatch(r"\[lines \d+\.\.\d+ omitted, use read with start=(\d+)\]", line)
        if ident and gap:
            return {"op": "read", "files": [ident], "start": int(gap[1])}
    return None


def paging(row: Data) -> Data | None:
    """Match leading continuations only. Stop credit at the first disagreement."""
    trial = row["trial"]
    files = snapshot(trial["name"])
    ids = list(range(1, len(files) + 1))
    stage = row["stages"][0]
    events = stage["events"]
    n = 0
    if not trial["inline"]:
        if not events or events[0]["status"] != "read":
            return None
        p = events[0]["plan"]
        if (p.get("files") or ids) != ids or p.get("start", 1) != 1:
            return None
        n = 1
    visible = view(files, ids)
    schedule: list[Data] = []
    while (op := next_page(visible)) is not None:
        if op in schedule or len(schedule) >= TOOL_LIMIT:
            raise ValueError("paging stalled")
        schedule.append(op)
        visible = view(files, op["files"], op["start"])
    if not schedule:
        return None
    paid = {c["at"]: c for c in stage["calls"]}
    exact = []
    for i, expected in enumerate(schedule, n):
        if i >= len(events) or events[i]["plan"] != expected or i not in paid:
            break
        exact.append(paid[i]["reply"].get("total_tokens", 0))
    return {
        "key": trial["key"],
        "continuations": [p["start"] for p in schedule],
        "exact_prefix": len(exact),
        "tokens_in_prefix": sum(exact),
        "direct_patch": len(events) > n and events[n]["plan"].get("op") in ("apply", "edit"),
    }


def analyze() -> Data:
    locked()
    primary = parse_json(SUMMARY.read_text("utf8"))
    more = parse_json(RESULT.read_text("utf8"))
    check(
        more["summary"] == text_hash(SUMMARY) and primary["receipts"] == text_hash(RECEIPTS),
        "wrong source data",
    )
    rows = primary["trials"]
    extra = more["review"]
    source = records()
    calls = requests(source, extra)
    matched = {arm: same_work(calls, arm) for arm in ARMS if arm != "plain"}
    units = rates(matched)
    for row, s in zip(rows, extra, strict=True):
        row["compatible"] = not any(r["new_failures"] for r in s["stages"])
    base = [r for r in rows if not r["repeat"]]
    common = {
        block
        for block in range(1, 37)
        if all(r["pass"] for r in rows if r["block"] == block and r["arm"] != "plain")
    }
    groups = {
        "primary": base,
        "repeat": [r for r in rows if r["repeat"]],
        "all": rows,
        "directory": [r for r in base if not r["inline"]],
        "preloaded": [r for r in base if r["inline"]],
        "common_pass_primary": [r for r in base if r["block"] in common and r["arm"] != "plain"],
        "common_pass_all": [r for r in rows if r["block"] in common and r["arm"] != "plain"],
    }
    stats = {
        k: {
            a: accounting([r for r in group if r["arm"] == a], calls, units[a])
            for a in ARMS
            if any(r["arm"] == a for r in group)
        }
        for k, group in groups.items()
    }
    # Preserve all attempts. A preloaded, non-interrupted node offers no
    # automatic first read or compulsory reconciliation to this controller.
    conditions = {}
    for preloading in (False, True):
        for cut in (False, True):
            bucket = [r for r in base if r["inline"] == preloading and bool(r["cut"]) == cut]
            label = ("preloaded" if preloading else "directory") + ("_cut" if cut else "_regular")
            conditions[label] = {
                a: accounting([r for r in bucket if r["arm"] == a], calls, units[a]) for a in ARMS
            }
    errors = []
    for r in rows:
        for p in r["parts"]:
            if p["pass"]:
                continue
            errors.append(
                {
                    "key": r["key"],
                    "stage": p["stage"],
                    "error": p["error"] or "hidden",
                    "checks": list(p["hidden_bad"]) if p["public"] else [],
                    "write_attempt": p["attempted"],
                    "submitted": p["public"],
                    "status": p["statuses"],
                }
            )
    return {
        "records": text_hash(RECEIPTS),
        "comparison": text_hash(SUMMARY),
        "supplement": text_hash(RESULT),
        "decisions": decisions(),
        "paging": [page for row in source if (page := paging(row)) is not None],
        "matches": matched,
        "first_view": {a: variability(rows, source, a) for a in ARMS},
        "conditions": conditions,
        "preamble_estimate": units,
        "stats": stats,
        "sensitivity": {a: sensitivity(base, a) for a in ARMS[1:]},
        "failed_stages": errors,
    }


def table(rows: list[Data], extra: list[Data]) -> str:
    # Scalar fields only. No model text, commands or test code in a spreadsheet.
    fields = (
        "block",
        "position",
        "key",
        "name",
        "family",
        "arm",
        "inline",
        "repeat",
        "cut",
        "pass",
        "verified",
        "public",
        "first",
        "reason",
        "requests",
        "commands",
        "local",
        "paid_reads",
        "recovery_requests",
        "rejected",
        "blocked_rewrites",
        "elapsed_us",
        "request_us",
        "tool_us",
        "ms",
        "input_tokens",
        "output_tokens",
        "total_tokens",
        "unmetered",
    )
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(
        [*fields, "matched_commands", "matched_tokens", "unseen_failures", "compatibility"]
    )
    for r, s in zip(rows, extra, strict=True):
        check(r["key"] == s["key"], "wrong review order")
        exact = [c for c in s["calls"] if c["exact"]]
        hidden = [
            str(p["stage"] + 1) + "." + k
            for p in r["parts"]
            if p["public"]
            for k in p["hidden_bad"]
        ]
        old = [str(p["stage"] + 1) + "." + k for p in s["stages"] for k in p["new_failures"]]
        values = [
            *[r[k] for k in fields],
            len(exact),
            sum(c["tokens"] for c in exact),
            "|".join(hidden),
            "|".join(old),
        ]
        check(
            not any(
                isinstance(v, str) and v.lstrip().startswith(("=", "+", "-", "@")) for v in values
            ),
            "non-literal field",
        )
        writer.writerow(values)
    return buffer.getvalue()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--publish", action="store_true")
    values = parser.parse_args()
    report = analyze()
    spreadsheet = table(
        parse_json(SUMMARY.read_text("utf8"))["trials"],
        parse_json(RESULT.read_text("utf8"))["review"],
    )
    if values.publish:
        write_json(DEST, report)
        with SHEET.open("x", encoding="utf8", newline="\n") as f:
            f.write(spreadsheet)
    check(SHEET.read_text("utf8") == spreadsheet, "different attempt sheet")
    check(digest(parse_json(DEST.read_text("utf8"))) == digest(report), "different diagnosis")
    print(report["decisions"], "planner decisions", report["preamble_estimate"], digest(report))
