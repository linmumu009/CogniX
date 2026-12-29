"""Read-only payback and blind-spot analysis of the sealed concept trials."""

from __future__ import annotations

from collections import Counter
from itertools import accumulate
import json
from pathlib import Path

from .concepts.cases import Data, labels, law
from .concepts.oracle import require
from .concepts.streams import streams
from .concepts.study import digest

HERE = Path(__file__).resolve().parent / "concepts"
REPORT = "57c4a8fd34d44e3f85bbe3815b277ce00f15d3fae087968a617669764101b082"


def load(folder: Path = HERE) -> tuple[Data, dict[str, dict[str, list[Data]]]]:
    report = json.loads((folder / "summary.json").read_text("utf8"))
    seal = json.loads((folder / "sealed.json").read_text("utf8"))
    require(digest(report) == REPORT and digest(seal) == report["seal"], "changed study")
    rows: dict[str, dict[str, list[Data]]] = {}
    for key, summary in report["rounds"].items():
        rows[key] = {}
        for group in ("pairs", "streams", "files"):
            path = folder / f"round-{key}-{group}.jsonl"
            raw = [json.loads(line) for line in path.read_text("utf8").splitlines()]
            require(
                len(raw) == summary[group]["rows"] and digest(raw) == summary[group]["digest"],
                "different evidence in " + path.name,
            )
            rows[key][group] = raw
    return seal["rounds"], rows


def horizons(series: list[list[int]], stops: list[int]) -> Data:
    # Report cumulative net savings, including expenses even on the last job.
    paths = [list(accumulate(s)) for s in series]
    require(all(len(p) == stops[-1] for p in paths), "incomplete workload")
    return {
        str(n): {
            "net": sum(p[n - 1] for p in paths),
            "ahead": sum(p[n - 1] > 0 for p in paths),
            "tied": sum(p[n - 1] == 0 for p in paths),
            "behind": sum(p[n - 1] < 0 for p in paths),
        }
        for n in stops
    }


def stable(sets: list[list[Data]]) -> Data:
    paths = []
    by_family: Counter[str] = Counter()
    for rows in sets:
        for r in rows:
            if r["condition"] != "sequence":
                continue
            paired = [p for p in rows if p["condition"] == "same" and p["group"] == r["group"]]
            require([p["index"] for p in paired] == list(range(24)), "unmatched targets")
            path = [p["cold"]["cost"] - p["warm"]["cost"] for p in paired]
            path[0] -= sum(z["spent"] for z in r["formation"])
            by_family[r["group"][0]] += sum(path)
            paths.append(path)
    return {"by_family": dict(by_family), "horizon": horizons(paths, [1, 6, 12, 18, 24])}


def break_even(paths: list[list[int]]) -> Data:
    cumulative = list(zip(*(accumulate(p) for p in paths), strict=True))
    result = {}
    for label, values in (
        ("pooled", list(map(sum, cumulative))),
        ("every", list(map(min, cumulative))),
    ):
        first = next((i for i, v in enumerate(values, 1) if v > 0), None)
        last_loss = max((i for i, v in enumerate(values, 1) if v <= 0), default=0)
        result[label] = {
            "first_positive": first,
            "positive_until_end_from": last_loss + 1 if last_loss < len(values) else None,
        }
    return result


def certificate(t: Data, path: list[int], y: list[int], billed: int) -> str:
    # Independent early-stop audit, using the saved indices only.
    rows = t["items"]
    k = t["goal"]["at_least"]
    need = k if sum(y) >= k else len(rows) - k + 1
    target = int(sum(y) >= k)
    require(
        len(set(path)) == len(path) and all(0 <= j < len(rows) for j in path), "invalid request"
    )
    pay = sum(rows[j]["cost"] for j in path)
    require(pay == billed <= t["budget"], "invalid bill")
    readings = [y[j] for j in path]
    require(
        readings.count(target) == need and readings[-1] == target, "late or unsupported verdict"
    )
    return "".join(map(str, readings))


def trace(row: Data, stream: Data) -> tuple[list[int], list[Data]]:
    require(row["materials"] == digest(stream) and row["switch"] == stream["switch"], "changed job")
    at = row["switch"]
    old, new = stream["first"], stream["second"]
    bills: Counter[int] = Counter()
    for i, n, _, _, _, ys in row["experiments"]:
        require(0 <= i < len(row["steps"]) and len(ys) == 2 * n, "bad study charge")
        words = [
            x
            for k in range(n + 1)
            for x in dict.fromkeys(("0" * (n - k) + "1" * k, "1" * k + "0" * (n - k)))
        ]
        require(ys == "".join(str(law(old if i < at else new, x)) for x in words), "bad experiment")
        bills[i] += len(ys)
    require(sum(bills.values()) == row["research"] <= 64, "study account")
    path = []
    window = []
    for i, (t, step) in enumerate(zip(stream["tasks"], row["steps"], strict=True)):
        w, c, mode, active, blank = step
        y = labels(old if i < at else new, t)
        observed = certificate(t, active, y, w)
        certificate(t, blank, y, c)
        path.append(c - w - bills[i])
        if at <= i < at + row["withdrawal_delay"]:
            past = labels(old, t)
            changed = [j for j in range(len(y)) if past[j] != y[j]]
            errors = [j for j in active if j in changed]
            require((not errors) == (mode == "original"), "wrong applicability before withdrawal")
            require(
                (mode == "withdrawn") == (i == at + row["withdrawal_delay"] - 1),
                "missed retirement",
            )
            window.append(
                {
                    "job": i + 1,
                    "goal": [t["goal"]["at_least"], len(y)],
                    "predicted": "".join(str(past[j]) for j in active),
                    "read": observed,
                    "unseen_changes": len(changed) - len(errors),
                    "binding": mode,
                    "research": bills[i],
                }
            )
    require(sum(path) == row["cold"] - row["warm"] - row["research"], "net cost mismatch")
    return path, window


def analyze(folder: Path = HERE) -> Data:
    rounds, archive = load(folder)
    paths = []
    longest: Data = {"steps": []}
    delays: Counter[str] = Counter()
    windows: Counter[str] = Counter()
    files: dict[str, Data] = {}
    for key, raw in archive.items():
        for j, (r, s) in enumerate(
            zip(raw["streams"], streams(rounds[key]["seed"]), strict=True), 1
        ):
            path, window = trace(r, s)
            paths.append(path)
            delays[str(len(window))] += 1
            if len(window) > len(longest["steps"]):
                longest = {"round": key, "case": j, "steps": window, "net": sum(path)}
            for record in window[:-1]:
                if record["predicted"] != record["read"]:
                    windows["observed_conflict"] += 1
                elif record["unseen_changes"]:
                    windows["only_unseen_conflict"] += 1
                else:
                    windows["identical_on_entire_card"] += 1
        cost = sum(len(r["warm"]) for r in raw["files"])
        cold = sum(len(r["cold"]) for r in raw["files"] if r["mode"] != "review")
        files[key] = {"including_reviews": cost, "blank": cold, "net": cold - cost}
    return {
        "stable": stable([r["pairs"] for r in archive.values()]),
        "streams": horizons(paths, [1, 6, 12, 24, 48, 96]),
        "break_even": break_even(paths),
        "withdrawal": dict(delays),
        "prior_to_withdrawal": dict(windows),
        "longest": longest,
        "files": files,
    }


if __name__ == "__main__":
    print(json.dumps(analyze(), indent=2, sort_keys=True))
