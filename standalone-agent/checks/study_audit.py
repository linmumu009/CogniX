"""External verifier for the frozen transfer study. No provider and no agent solver.

Only regenerate the sealed fixture. Read the files and issue a fresh CLI replay.
Use the task's private keys as a test oracle, not the agent's proposed program.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
import subprocess
import sys
import tempfile
from collections import Counter, defaultdict
from pathlib import Path
from random import Random
from typing import Any

from proposal_agent.bench import Keys, World, pair

BASE = Path(__file__).resolve().parents[1]
STUDIES = BASE / "checks" / "studies"
Data = dict[str, Any]


def check(value: object, message: str) -> None:
    if not value:
        raise AssertionError(message)


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def checksum(value: object) -> str:
    return digest(
        json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode()
    )


def read(file: Path) -> Data:
    value = json.loads(file.read_bytes())
    data: Data = value["data"]
    check(checksum(data) == value["checksum"], "bad receipt " + file.name)
    return data


def enumerate_files(folder: Path) -> dict[str, bytes]:
    return {
        p.relative_to(folder).as_posix(): p.read_bytes() for p in folder.rglob("*") if p.is_file()
    }


def numbering(rows: list[list[int]], keys: Keys) -> list[int]:
    """Group the original row indices and sort keys from least to most important."""
    columns, order = keys
    groups: dict[tuple[int, ...], list[int]] = defaultdict(list)
    for i, data in enumerate(rows):
        groups[tuple(data[col - 1] for col in columns)].append(i)
    result = [0] * len(rows)
    for batch in groups.values():
        for col in reversed(order):
            batch.sort(key=lambda i: rows[i][abs(col) - 1], reverse=col < 0)
        for rank, i in enumerate(batch, 1):
            result[i] = rank
    return result


def verify_book(tree: dict[str, bytes], world: World, keys: Keys) -> int:
    """Read every line and reference independently of the shared renderer."""
    total = 0
    top = tree["索引.md"].decode().split("\n\n")
    check(len(top) == 1 + len(world.batches) and top[0] == "# 编号索引", "book index")
    for i, rows in enumerate(world.batches, 1):
        folder = f"册{i}"
        check(top[i].strip() == f"[{folder}]({folder}/清单.md)", "misdirected index")
        listing = tree[f"{folder}/清单.md"].decode().split("\n\n")
        check(listing[:2] == [f"# {folder}", "[目录](../索引.md)"], "return link")
        labels = numbering(rows, keys)
        for j, (row, label, line) in enumerate(zip(rows, labels, listing[2:], strict=True), 1):
            ident, fields, ref = line.strip().split(" | ")
            check(
                ident == f"{folder}-{j:02d}" and list(map(int, fields.split())) == row,
                "record dropped or changed",
            )
            check(ref == f"[编号{label}](附注/{j:02d}.md)", "incorrect label or destination")
            target = tree[f"{folder}/附注/{j:02d}.md"].decode().strip().split("\n\n")
            check(
                target == [f"# 编号{label}", f"记录 {ident}", "[来源](../清单.md)"], "wrong reference owner"
            )
            total += 1
    check(len(tree) == 1 + len(world.batches) + total, "unexpected extra pages")
    return total


def check_copy(root: Path, world: World, info: Data) -> int:
    area = root / "copies" / info["id"]
    work = area / "review"
    actual = enumerate_files(work / "live/pages")
    source = enumerate_files(area / "proposed")
    baseline = enumerate_files(area / "before")
    check(
        source
        == actual
        == enumerate_files(work / "original")
        == enumerate_files(work / "results/000002/pages"),
        "installed bytes were not the proposed revision",
    )
    check(
        baseline == enumerate_files(work / "baseline") and baseline != actual, "baseline mismatch"
    )
    check(len(actual) == info["copy"]["pages"], "wrong final count")
    check(read(work / "live/ticket.json")["id"] == "000005", "wrong activation")
    check(
        read(work / "results/000006/receipt.json")["effect"] == "applied",
        "application not confirmed",
    )
    con = sqlite3.connect((work / "journal.sqlite").as_uri() + "?mode=ro", uri=True)
    try:
        events = [json.loads(blob) for (blob,) in con.execute("SELECT body FROM log ORDER BY seq")]
    finally:
        con.close()
    check(
        [e["ticket"]["op"] for e in events if e["type"] == "reserve"]
        == ["read", "draft", "count", "verify", "apply", "lookup"],
        "stage-two rules bypassed",
    )
    check(
        [e["id"] for e in events if e["type"] == "send"] == [f"{i:06d}" for i in range(1, 7)],
        "wrong debits",
    )
    check(sum(e["type"] == "deliver" for e in events) == 1, "duplicate or absent delivery")
    verify_book(baseline, world, world.before)
    return verify_book(actual, world, world.target)


def check_pair(root: Path, item: Data, seed: int, counts: Counter[str]) -> None:
    kind = int(item["id"].split("-")[-1])
    p = pair(seed, kind)
    counts["pairs"] += 1
    if not item["arms"]:
        check(item["status"] != "passed", "claimed completion without any experiment")
        return
    plan = item["prediction"]
    predicted = plan["forecasts"]
    check(predicted[0] != predicted[1], "uninformative probe")
    successful = 0
    overturned = 0
    for world, branch in zip(p.arms, item["arms"], strict=True):
        old_id = branch["id"]
        path = root / "evidence"
        check(read(path / (old_id + "-experiment.json"))["cost"] == 1, "lost experiment")
        actual = numbering(plan["probe"], world.before)
        check(
            actual == read(path / (old_id + "-reading.json"))["actual"], "invalid observed result"
        )
        if branch["status"] != "delivered":
            check(not (root / "copies" / old_id / "review/live").exists(), "unapproved application")
            continue
        check(
            branch["explanation"] == [list(v) for v in world.before],
            "explanation differs from hidden rule",
        )
        check(branch["repair"] == [list(v) for v in world.target], "wrong repair, even if it fits")
        witness = next(
            (
                [i, x, y]
                for i, (x, y) in enumerate(zip(predicted[0], actual, strict=True), 1)
                if x != y
            ),
            [0, 0, 0],
        )
        check(
            branch["witness"] == witness and branch["refuted"] == (witness[0] != 0),
            "wrong belief update",
        )
        check((branch["repair"] != plan["tentative"]) == branch["refuted"], "wrong repair change")
        counts["records"] += check_copy(root, world, branch)
        counts["pages"] += branch["copy"]["pages"]
        counts["pairs_checked"] += branch["pairs"]
        counts["copies"] += 1
        overturned += branch["refuted"]
        successful += 1
    if item["status"] == "passed":
        check((successful, overturned) == (2, 1), "missing paired reversal or retention")
        counts["paired_success"] += 1
        counts[f"export_{kind}"] += 1


def signal_value(row: list[int], program: list[int]) -> bool:
    op, x, y = program
    check(1 <= x <= len(row) and 1 <= y <= len(row) and x != y and op in (1, 2, 3), "bad predicate")
    a, b = row[x - 1], row[y - 1]
    return (a - b == 0, a - b < 0, (a - b) % 2 == 0)[op - 1]


def check_signal(
    root: Path, item: Data, seed: int, calls: list[Data], counts: Counter[str]
) -> None:
    counts["logs"] += 1
    stages = int(item["id"].split("-")[-1])
    critical = Random(seed).randrange(2, stages)
    previous = None
    for v in item["versions"]:
        label = f"logs-{stages}-v" + str(v["version"])
        ix = next(i for i, c in enumerate(calls, 1) if c["label"].startswith(label + "-"))
        material = read(root / f"requests/{ix:03d}.json")["task"]["data"]["rows"]
        col = v["predicate"]

        def distinguishes(which: list[int]) -> bool:
            chosen = {signal_value(row, which) for row in material[critical - 1]}
            others = {
                signal_value(row, which)
                for s, rows in enumerate(material, 1)
                if s != critical
                for row in rows
            }
            return bool(chosen and others and chosen.isdisjoint(others))

        check(distinguishes(col), "new predicate ambiguous")
        if previous is not None:
            check(not distinguishes(previous), "old predicate was not refuted")
            bit, s, i, t, j = v["counterexample"]
            check(
                critical in (s, t)
                and s != t
                and signal_value(material[s - 1][i - 1], previous)
                == bit
                == signal_value(material[t - 1][j - 1], previous),
                "wrong or missing overlapping result",
            )
        previous = col
        actual_row = read(root / f"evidence/{label}-field.json")["row"]
        cost = read(root / f"evidence/{label}-debit.json")["cost"]
        actual = read(root / f"evidence/{label}-paid-reading.json")
        check(cost == (1 if stages == 4 else 2), "observation price")
        check(actual["bit"] == signal_value(actual_row, col), "wrong actual bit")
        check(
            actual["remaining"]
            == [
                s
                for s, variants in enumerate(material, 1)
                if any(signal_value(row, col) == actual["bit"] for row in variants)
            ],
            "eliminated feasible result",
        )
        check(
            v["controls"] == 4
            and v["coverage"]["paths"] == stages * 2
            and v["coverage"]["worst"] <= item["budget"],
            "bad coverage",
        )
        counts["versions"] += 1
        counts["outcomes"] += stages * 2
    if item["status"] == "passed":
        check(len(item["versions"]) == 2, "missing changed material")
        counts["log_success"] += 1
        counts[f"logs_{stages}"] += 1


def audit(root: Path, manifest: Data) -> Counter[str]:
    tape = read(root / "tape.json")
    report = read(root / "report.json")
    check(
        tape["manifest"] == manifest and tape["scope"] == checksum(manifest) == report["scope"],
        "wrong cohort",
    )
    calls = tape["calls"]
    check(len(calls) == report["calls"] <= manifest["limit"], "model budget")
    check(
        len(list((root / "requests").iterdir()))
        == len(calls)
        == len(list((root / "answers").iterdir())),
        "unsettled request",
    )
    counts: Counter[str] = Counter()
    counts["calls"] = len(calls)
    for i, c in enumerate(calls, 1):
        req = read(root / f"requests/{i:03d}.json")
        back = read(root / f"answers/{i:03d}.json")
        check(back["request"] == checksum(req) and back["result"] == c["result"], "wrong response")
        check(req["question"] == checksum(req["task"]) == c["question"], "different question")
        check(c["kind"] == req["task"]["kind"] and c["label"] == req["label"], "wrong question")
        check(
            not set(req["task"]["data"]) & {"target", "secret", "witness", "remaining", "solution"},
            "hidden evidence leaked",
        )
        if "error" in c["result"]:
            counts["invalid_replies"] += 1
        counts["tokens"] += c["result"].get("tokens", 0)
    check(counts["tokens"] == report["tokens"], "usage mismatch")
    seed = manifest["seed"]
    check(len(report["pairs"]) == 3 and len(report["signals"]) == 2, "incomplete denominator")
    for item in report["pairs"]:
        check_pair(root, item, seed, counts)
    for item in report["signals"]:
        check_signal(root, item, seed, calls, counts)
    check(
        len(list(root.glob("copies/*/review/live/pages"))) == counts["copies"],
        "unattributed application",
    )
    return counts


def replay(tape: Path, where: Path) -> None:
    cmd = [
        sys.executable,
        "-B",
        "-I",
        "-S",
        str(BASE),
        "study",
        "replay",
        str(where),
        "--tape",
        str(tape),
    ]
    proc = subprocess.run(cmd, cwd=where.parent, capture_output=True, timeout=360)
    check(proc.returncode in (0, 4), "replay error " + proc.stdout[:220].decode())
    check(json.loads(proc.stdout)["sent_now"] == 0, "unexpected model request")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--live-roots", nargs=2, type=Path, help="audit two already completed local runs offline"
    )
    parser.add_argument("--cohort", type=Path, default=STUDIES)
    parser.add_argument(
        "--expect-miss", action="store_true", help="check that an earlier batch still fails"
    )
    args = parser.parse_args()
    folder = args.cohort.resolve()
    spec = json.loads((folder / "frozen.json").read_bytes())
    total: Counter[str] = Counter()
    for i, manifest in enumerate(spec["sets"], 1):
        with tempfile.TemporaryDirectory(prefix="study-check-") as scratch:
            root = Path(scratch).resolve() / "replayed"
            if args.live_roots:
                root = args.live_roots[i - 1].resolve()
                check(read(root / "report.json")["origin"] == "desktop", "not an original run")
            else:
                replay(folder / f"round-{i}.json", root)
            results = audit(root, manifest)
            print(json.dumps({"seed": manifest["seed"], **results}, sort_keys=True), flush=True)
            total.update(results)
    passed = (
        total["pairs"] == 6
        and total["paired_success"] >= 5
        and total["logs"] == 4
        and total["log_success"] >= 3
        and all(total[k] > 0 for k in ("export_2", "export_3", "export_4", "logs_4", "logs_5"))
    )
    print(json.dumps({"qualified": passed, **total}, sort_keys=True))
    check(passed != args.expect_miss, "unexpected batch decision")


if __name__ == "__main__":
    main()
