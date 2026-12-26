"""Optional race test. Watch public file operations and kill the CLI from outside.

No injected hook or child cooperation. A marker can move before the OS delivers
the kill. Judge the actual settled filesystem, never the intended timing.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
import time
from collections import Counter
from pathlib import Path

from .copy_trials import BASE, Tree, audit, check, command, read_tree


def kill_at(work: Path, markers: list[Path]) -> None:
    with subprocess.Popen(
        [
            sys.executable,
            "-I",
            "-B",
            "-S",
            str(BASE),
            "copy",
            "run",
            str(work),
            "--steps",
            "2",
            "--json",
        ],
        cwd=work.parent,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    ) as child:
        deadline = time.monotonic() + 60
        try:
            while not any(marker.exists() for marker in markers):
                check(child.poll() is None and time.monotonic() < deadline, "did not reach marker")
                time.sleep(0.001)
            child.kill()
        finally:
            if child.poll() is None:
                child.kill()
            out, err = child.communicate(timeout=15)
        check(
            child.returncode != 0 and not out and not err,
            ("missed kill", child.returncode, err[:200]),
        )


def documents(parent: Path, n: int) -> tuple[Tree, str]:
    src = parent / "input"
    src.mkdir()
    paths = [f"第{i:02d}章/guide.md" for i in range(24)]
    expected = {"home.md": "\n".join(f"[{i}]({p})" for i, p in enumerate(paths)).encode()}
    for i, name in enumerate(paths):
        expected[name] = (
            f"# case {n}, page {i}\r\n" + "资料 " * 1000 + f"\n[下一页](../{paths[(i+1)%len(paths)]})"
        ).encode()
    for name, content in expected.items():
        dest = src / name
        dest.parent.mkdir(exist_ok=True)
        dest.write_bytes(content)
    (parent / "untouched").write_bytes(b"not a work file")
    return expected, paths[n % len(paths)]


def exercise(parent: Path, n: int, stats: Counter[str]) -> None:
    work = parent / "controlled"
    expected, missing = documents(parent, n)
    command(
        work,
        "init",
        "--task",
        "review",
        "--source",
        str(parent / "input"),
        "--missing",
        missing,
        "--budget",
        "7",
    )
    command(work, "run", "--steps", "1")
    kill_at(work, [work / "inbox/000002/pages/home.md", work / "results/000002"])
    stats["kills"] += 1
    staged = work / "inbox/000002/pages"
    if staged.exists() and read_tree(staged) != expected:
        stats["incomplete_drafts"] += 1
    for _ in range(6):
        d = command(work, "run", "--steps", "1")
        if d["choice"] == "apply":
            break
    check(d["choice"] == "apply" and d["delivered"] is False, d)
    retried = int(d["candidate"] != "000002")
    check(d["budget"]["spent"] == 4 + retried, d)
    check(read_tree(work / d["directory"]) == expected, "incomplete draft selected")
    key = f"{len(d['attempts'])+1:06d}"
    markers = [work / "live"]
    if n % 2 == 0:
        markers.insert(0, work / "inbox" / key / "pages/home.md")
    kill_at(work, markers)
    stats["kills"] += 1
    installed = (work / "live").exists()
    command(work, "revise", "diff", "--base", "1")
    command(work, "invalidate", "count")
    held = command(work, "status")
    if held["pending"]:
        wait = command(work, "run", "--no-query")
        check(wait["status"] == "reconcile" and wait["budget"] == held["budget"], wait)
        stats["waited"] += 1
    final = command(work, "run")
    check(final["delivered"] and final["budget"]["spent"] == 6 + retried, final)
    check(len(final["effects"]) == 1 and final["effects"][0]["id"] == key, final)
    effect = "applied" if installed else "no_effect"
    check(final["effects"][0]["effect"] == effect and (work / "live").exists() == installed, final)
    if not installed:
        check((work / "void" / key).is_dir(), "uncertain application")
    check(sum(a["op"] == "apply" for a in final["attempts"]) == 1, "reissued after change")
    audit(work, final, expected, missing, stats)
    check(command(work, "run") == final, "unstable replay")
    stats["already_installed" if installed else "fenced"] += 1
    stats["trials"] += 1


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--rounds", type=int, default=3, help="pairs of early and late application cuts"
    )
    args = parser.parse_args()
    if args.rounds < 1:
        parser.error("rounds must be positive")
    stats: Counter[str] = Counter()
    for n in range(2 * args.rounds):
        with tempfile.TemporaryDirectory(prefix="live-interrupt-") as tmp:
            parent = Path(tmp).resolve()
            check(parent.parent == Path(tempfile.gettempdir()).resolve(), "unexpected test root")
            exercise(parent, n, stats)
    print(json.dumps(dict(stats), sort_keys=True))


if __name__ == "__main__":
    main()
