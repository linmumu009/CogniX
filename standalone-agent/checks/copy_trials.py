"""Black-box recovery experiment. Each command starts a new, isolated interpreter.

No agent imports. The expected paths and outcomes are derived from the private
fixture and the selected interruption, not from the decision graph or producer.
"""

from __future__ import annotations

import argparse
import json
import random
import subprocess
import sys
import tempfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from itertools import islice
from pathlib import Path
from typing import Any, Iterator

BASE = Path(__file__).resolve().parents[1]
Data = dict[str, Any]
Tree = dict[str, bytes]
PHASES = (
    "before",
    "commit-reserve",
    "reserved",
    "commit-send",
    "sent",
    "accepted",
    "writing",
    "ready",
    "effect",
    "commit-receipt",
    "recorded",
)
EARLY = {"sent", "accepted", "writing"}
TRUTHS = {"collect": "采集", "merge": "合并", "pack": "装包"}
ACTIONS = {
    "packing": ["collect", "merge", "build", "verify"],
    "review": ["read", "draft", "count", "verify", "apply", "lookup"],
}


def check(value: object, detail: object) -> None:
    if not value:
        raise AssertionError(detail)


def command(work: Path, verb: str, *args: str, kill: bool = False) -> Data:
    proc = subprocess.run(
        [sys.executable, "-I", "-B", "-S", str(BASE), "copy", verb, str(work), *args, "--json"],
        cwd=work.parent,
        capture_output=True,
        timeout=60,
    )
    check(
        proc.returncode == (86 if kill else 0),
        (verb, args, proc.returncode, proc.stdout.decode()[:1200], proc.stderr.decode()[:600]),
    )
    if kill:
        return {}
    data: Data = json.loads(proc.stdout)
    return data


def read_tree(folder: Path) -> Tree:
    return {
        p.relative_to(folder).as_posix(): p.read_bytes() for p in folder.rglob("*") if p.is_file()
    }


def samples(parent: Path, rng: random.Random) -> tuple[Tree, str]:
    names = [f"章{i}-{rng.randrange(10000)}" for i in range(rng.randint(2, 5))]
    page = f"guide-{rng.randrange(10000)}.md"
    tree: Tree = {"home.md": "\n".join(f"[{s}]({s}/{page})" for s in names).encode()}
    for i, title in enumerate(names):
        text = f"# {title}\r\n\r\n原样保留空白  \r\n[继续](../{names[(i+1)%len(names)]}/{page})"
        tree[title + "/" + page] = (text + ("\n" if i % 2 else "")).encode()
    for path, body in tree.items():
        file = parent / "input" / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(body)
    (parent / "untouched").write_bytes(b"not a work file")
    return tree, rng.choice(names) + "/" + page


def sites(ops: list[str]) -> Iterator[str]:
    for op in ops:
        for phase in PHASES:
            yield f"{op}:{phase}"
        if op == "build":
            yield "build:retired"
    yield "deliver:before"
    yield "deliver:commit"
    yield "deliver:recorded"


def cases(family: str) -> Iterator[tuple[str, list[str], str, int]]:
    if family == "drift":
        for phase in ("before", "commit-reserve", "reserved", "commit-send"):
            for change in ("body", "link", "path", "diff"):
                for limit in (9, 8, 7):
                    yield "review", [f"apply:{phase}"], change, limit
    elif family == "tight":
        for truth in (*TRUTHS, "review"):
            ops = ACTIONS["review" if truth == "review" else "packing"].copy()
            if truth == "collect":
                ops[1] = "refill"
            for op in ops:
                if op == "lookup":
                    continue
                for phase in ("sent", "accepted", "writing", "ready"):
                    if phase == "ready" and op != "apply":
                        continue
                    yield truth, [f"{op}:{phase}"], "tight", 6 if truth == "review" else 4
    elif family == "compound":
        yield "merge", [
            "collect:reserved",
            "collect:ready",
            "collect:effect",
            "merge:accepted",
            "merge:ready",
            "build:writing",
            "build:effect",
            "verify:ready",
            "deliver:recorded",
        ], "", 6
        for cut in ("sent", "ready", "effect"):
            yield "review", [
                "read:effect",
                "draft:reserved",
                "draft:writing",
                "draft:ready",
                "count:effect",
                "verify:recorded",
                f"apply:{cut}",
                "lookup:accepted",
                "lookup:ready",
                "lookup:effect",
                "deliver:recorded",
            ], "count", 7
    elif family == "change":
        for phase in PHASES:
            for group in ("count", "shared", "verify"):
                yield "review", [f"apply:{phase}"], group, 6
            yield "review", [f"apply:{phase}"], "shared", 8
    elif family == "packing":
        for truth in TRUTHS:
            ops = ACTIONS["packing"].copy()
            if truth == "collect":
                ops[1] = "refill"
            for site in sites(ops):
                extra = int(site.split(":")[1] in EARLY)
                yield truth, [site], "", 4 + extra
    elif family == "review":
        for site in sites(ACTIONS["review"]):
            op, phase = site.split(":")
            if op == "apply":
                extra = 2 * int(phase in EARLY | {"ready"})
            else:
                extra = int(phase in EARLY and op != "lookup")
            yield "review", [site], "", 6 + extra


def audit(
    work: Path,
    d: Data,
    original: Tree,
    missing: str,
    stats: Counter[str],
    baseline: Tree | None = None,
) -> None:
    check(read_tree(work.parent / "input") == original, "external original changed")
    check(read_tree(work / "original") == original, "input snapshot changed")
    if baseline is None:
        baseline = {n: b for n, b in original.items() if n != missing}
    else:
        check(read_tree(work.parent / "old") == baseline, "supplied baseline changed")
    check(read_tree(work / "baseline") == baseline, "baseline changed")
    check(not any((work / "inbox").iterdir()), "unsettled slot")
    check((work.parent / "untouched").read_bytes() == b"not a work file", "boundary violation")
    check(not d["pending"] and not d["outstanding"], d)
    rows = d["attempts"]
    check(len({a["id"] for a in rows}) == len(rows), "attempt reused")
    debit = sum(a["status"] != "released" for a in rows)
    check(
        d["budget"]
        == {
            "limit": d["budget"]["limit"],
            "spent": debit,
            "reserved": 0,
            "available": d["budget"]["limit"] - debit,
        },
        d["budget"],
    )
    check(debit <= d["budget"]["limit"], "overspent")
    seen = set()
    for a in rows:
        if a["status"] == "released":
            continue
        if a["status"] == "no_effect":
            check((work / "void" / a["id"]).is_dir(), "missing fence")
            continue
        check(a["status"] in ("confirmed", "applied"), a)
        folder = work / "live" if a["op"] == "apply" else work / "results" / a["id"]
        token = json.loads((folder / "ticket.json").read_bytes())["data"]
        check(token["id"] == a["id"] and token["intent"] == a["intent"], "wrong ticket")
        check((folder / "receipt.json").is_file(), "missing receipt")
        if a["op"] in ("apply", "build", "draft", "refill"):
            check(a["intent"] not in seen, "duplicate visible effect")
            seen.add(a["intent"])
    expected = {a["id"] for a in rows if a["status"] == "confirmed"}
    check({p.name for p in (work / "results").iterdir()} == expected, "unaccounted effect")
    check(
        sum(a["status"] == "applied" for a in rows) == int((work / "live").exists()),
        "duplicate install",
    )
    if (work / "live").exists():
        check(read_tree(work / "live" / "pages") == original, "installed bytes differ")
    if d["delivered"]:
        check(d["delivery_count"] == 1 and all(g["met"] for g in d["goals"].values()), d)
        check(read_tree(work / d["directory"]) == original, "candidate bytes differ")
        edits = {
            "remove": sorted(set(baseline) - set(original)),
            "add": sorted(set(original) - set(baseline)),
            "replace": sorted(
                name for name in baseline if name in original and baseline[name] != original[name]
            ),
        }
        check(d["report"]["edits"] == edits == d["edits"], "wrong change set")
        patch = (work / d["diff"]).read_text(encoding="utf-8")
        changed = sorted(edits["add"] + edits["remove"] + edits["replace"])
        check(
            [line[5:] for line in patch.splitlines() if line.startswith("diff ")] == changed,
            "bad diff",
        )
        check(set(d["report"]["paths"]) == set(original), "missing verified path")
        check(len(d["report"]["links"]) == 2 * (len(original) - 1), "bad link count")
    else:
        check(d["delivery_count"] == 0, "false completion")
    stats["charged"] += debit
    stats["effects"] += len(seen)
    stats["no_effect"] += sum(a["status"] == "no_effect" for a in rows)


def ops_no_retry(d: Data) -> bool:
    ops = [a["op"] for a in d["attempts"]]
    return len(set(ops)) == len(ops) and sum(a["status"] == "no_effect" for a in d["attempts"]) == 1


def drift(
    work: Path, original: Tree, missing: str, cut: str, change: str, limit: int, stats: Counter[str]
) -> None:
    """Two real directories with equal page counts. Damage the checked candidate
    outside the program after it decided to apply, but before dispatch."""
    old = original.copy()
    del old[missing]
    old["home.md"] = b"# Previous edition\n\n[Note](note.md)\n"
    old["note.md"] = b"old only\n"
    for name, data in old.items():
        f = work.parent / "old" / name
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(data)
    command(
        work,
        "init",
        "--task",
        "review",
        "--source",
        str(work.parent / "input"),
        "--baseline",
        str(work.parent / "old"),
        "--budget",
        str(limit),
    )
    command(work, "run", "--crash", cut, kill=True)
    stats["hard_exits"] += 1
    checked = work / "results" / "000002"
    check(read_tree(checked / "pages") == original, "expected a verified candidate")
    page = checked / "pages" / missing
    if change == "path":
        page.rename(page.with_name("moved.md"))
    elif change == "diff":
        (checked / "change.diff").write_bytes(b"no changes")
    elif change == "link":
        page.write_bytes(b"[continue](../absent.md)")
    else:
        data = page.read_bytes()
        page.write_bytes(b"!" + data[1:])
    damaged = read_tree(checked)
    if limit == 7:
        command(work, "revise", "diff", "--base", "1")
    result = command(work, "run")
    expected = "over_budget" if limit == 8 else "deliver"
    check(result["status"] == expected and result["delivered"] == (limit != 8), result)
    check(result["budget"]["spent"] == (4 if limit == 8 else limit), result)
    check(set(result["stale"]) == {"000002", "000003", "000004"}, "invalid support survived")
    check(read_tree(checked) == damaged, "overwrote disputed evidence")
    check(len(result["effects"]) == int(limit == 9), "unauthorized application")
    check((work / "live").exists() == (limit == 9), "wrong active tree")
    if limit == 8:
        check(result["slack"] == -1 and result["candidate"] is None, result)
    else:
        check(result["candidate"] != "000002" and result["verification"] != "000004", result)
    audit(work, result, original, missing, stats, old)
    check(command(work, "run") == result, "drift on replay")
    stats["trials"] += 1
    stats[expected] += 1


def trial(
    parent: Path,
    rng: random.Random,
    stats: Counter[str],
    truth: str,
    cuts: list[str],
    change: str,
    limit: int,
) -> None:
    work = parent / "controlled"
    original, missing = samples(parent, rng)
    if change in ("body", "link", "path", "diff"):
        drift(work, original, missing, cuts[0], change, limit, stats)
        return
    task = "review" if truth == "review" else "packing"
    loss = "merge" if task == "review" else truth
    command(
        work,
        "init",
        "--task",
        task,
        "--loss",
        loss,
        "--source",
        str(parent / "input"),
        "--missing",
        missing,
        "--budget",
        str(limit),
    )
    installed = False
    expected = "over_budget" if change == "tight" else "deliver"
    spent = limit
    if change == "tight":
        sequence = ACTIONS[task].copy()
        if truth == "collect":
            sequence[1] = "refill"
        failed_op = cuts[0].split(":")[0]
        spent = sequence.index(failed_op) + 1 + int(failed_op == "apply")
    for cut in cuts:
        command(work, "run", "--crash", cut, kill=True)
        stats["hard_exits"] += 1
        op, phase = cut.split(":")
        if phase == "writing" and op in ("draft", "build", "apply", "refill"):
            slots = list((work / "inbox").iterdir())
            check(len(slots) == 1, "expected one incomplete write")
            if op == "refill":
                fragment = (slots[0] / "recovered.md").read_bytes()
                complete = original[missing]
            else:
                fragments = read_tree(slots[0] / "pages")
                check(len(fragments) == 1, "unexpected staged files")
                name, fragment = next(iter(fragments.items()))
                complete = original[name]
            check(
                fragment == complete[: len(complete) // 2] and 0 < len(fragment) < len(complete),
                "partial write",
            )
            stats["partial_files"] += 1
        if op == "apply" and change and change != "tight":
            sent = phase not in ("before", "reserved", "commit-reserve", "commit-send")
            installed = phase in ("effect", "commit-receipt", "recorded")
            command(work, "revise", "diff", "--base", "1")
            command(work, "invalidate", change)
            extra = {"count": 0, "verify": 1, "shared": 2}[change]
            if len(cuts) == 1:
                spent = 6 if sent else 4
                if spent + extra > limit:
                    expected = "over_budget"
                else:
                    spent += extra
            if sent:
                blocked = command(work, "run", "--no-query")
                check(
                    blocked["status"] == "reconcile"
                    and blocked["budget"]["spent"] == 5 + int(len(cuts) > 1)
                    and blocked["choice"] is None,
                    blocked,
                )
                stats["query_withheld"] += 1
    final = command(work, "run")
    check(final["status"] == expected, (expected, final))
    check(final["budget"]["spent"] == spent, (spent, final))
    check(final["delivered"] == (expected == "deliver"), final)
    if change == "tight":
        check(ops_no_retry(final) and final["slack"] == (-2 if failed_op == "apply" else -1), final)
        check(not (work / "live").exists(), final)
    elif task == "packing":
        check(final["goals"]["首次缺页位置"]["answer"] == TRUTHS[truth], final)
        check(not (work / "traces").exists(), "traces survived rebuild")
    else:
        check((work / "live").exists() == (installed if change else True), final)
        if change and final["effects"]:
            check(len(final["effects"]) == 1, "reapplied after cancellation")
            check(final["effects"][0]["effect"] == ("applied" if installed else "no_effect"), final)
    audit(work, final, original, missing, stats)
    check(command(work, "run") == final, "reopened work repeated or drifted")
    stats["trials"] += 1
    stats[expected] += 1


def main() -> None:
    families = ["packing", "review", "change", "compound", "tight", "drift"]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--family", choices=["all", *families], default="all")
    parser.add_argument("--seed", type=int, default=20261226)
    parser.add_argument("--limit", type=int)
    parser.add_argument("--jobs", type=int, choices=range(1, 9), default=1)
    args = parser.parse_args()
    if args.limit is not None and args.limit < 1:
        parser.error("limit must be positive")
    print(json.dumps(vars(args), sort_keys=True), flush=True)
    for family in families:
        if args.family not in (family, "all"):
            continue
        stats: Counter[str] = Counter()

        def evaluate(item: tuple[int, tuple[str, list[str], str, int]]) -> Counter[str]:
            # Each case has an independent, reproducible generator, directory and owner.
            n, params = item
            rng = random.Random(f"{args.seed}/{family}/{n}")
            counts: Counter[str] = Counter()
            try:
                with tempfile.TemporaryDirectory(prefix="controlled-") as tmp:
                    base = Path(tmp).resolve()
                    check(
                        base.parent == Path(tempfile.gettempdir()).resolve(), "unexpected test root"
                    )
                    trial(base, rng, counts, *params)
            except Exception:
                print("failed", family, n, params, flush=True)
                raise
            return counts

        with ThreadPoolExecutor(max_workers=args.jobs) as pool:
            for counts in pool.map(evaluate, enumerate(islice(cases(family), args.limit))):
                stats.update(counts)
        print(json.dumps({family: dict(stats)}, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
