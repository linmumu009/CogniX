"""Prepare a new controlled tree from an example or a read-only Markdown directory."""

from __future__ import annotations

import difflib
import os
from pathlib import Path, PurePosixPath
from uuid import uuid4

from decision_agent.model import parse_json

from . import journal
from .files import (
    Data,
    Tree,
    directory,
    identity,
    index,
    make_pages,
    pages,
    put_record,
    require,
    safe_name,
    stamp,
    write_new,
)
from .verify import links

SAMPLE: Tree = {
    "index.md": "# 使用手册\n\n[安装](start/guide.md) · [维护](care/guide.md)\n".encode(),
    "start/guide.md": "# 安装\n\n将文件放入工作目录。\n\n[下一页](../care/guide.md)\n".encode(),
    "care/guide.md": "# 维护\n\n保留一份原始记录，再检查更新。\n\n[返回](../index.md)\n".encode(),
}
MAX_DIFF = 10 * 1024 * 1024
LOSSES = ("collect", "merge", "pack")
MODES = {"packing": ("full", "copy", "diagnose", "stop"), "review": ("apply", "diff", "stop")}


def definition(task: str) -> Data:
    require(task in MODES, "未知的动作目录")
    path = Path(__file__).resolve().parents[1] / "examples" / (task + ".json")
    data: Data = parse_json(path.read_text(encoding="utf-8"))
    return data


def repair(before: Tree, desired: Tree) -> tuple[Tree, Data]:
    """Edit a private version by relative path. Preserve every unchanged byte."""
    output = before.copy()
    delta: Data = {"add": [], "replace": [], "remove": []}
    for path in sorted(before.keys() | desired.keys()):
        if path not in desired:
            delta["remove"].append(path)
            del output[path]
        elif path not in before:
            delta["add"].append(path)
            output[path] = desired[path]
        elif before[path] != desired[path]:
            delta["replace"].append(path)
            output[path] = desired[path]
    return output, delta


def changes(before: Tree, after: Tree) -> bytes:
    lines = []
    for name in sorted(before.keys() | after.keys()):
        if before.get(name) == after.get(name):
            continue
        lines.append(f"diff {name}\n")
        for line in difflib.unified_diff(
            before.get(name, b"").decode().splitlines(True),
            after.get(name, b"").decode().splitlines(True),
            fromfile="a/" + name if name in before else "/dev/null",
            tofile="b/" + name if name in after else "/dev/null",
        ):
            lines.append(line if line.endswith("\n") else line + "\n\\ No newline at end of file\n")
    patch = "".join(lines).encode()
    require(len(patch) <= MAX_DIFF, "差异超出本实验的容量")
    return patch


def prepare(
    location: Path,
    *,
    task: str = "packing",
    source: Path | None = None,
    missing: str | None = None,
    loss: str = "merge",
    budget: int | None = None,
    baseline_dir: Path | None = None,
) -> Path:
    require(task in MODES and loss in LOSSES, "未知副本任务或工序")
    limit = (4 if task == "packing" else 6) if budget is None else budget
    require(type(limit) is int and 0 <= limit <= 100, "额度必须是 0 至 100 的整数")
    safe_name(location.name)
    root = directory(location.parent) / location.name
    require(not os.path.lexists(root), "请使用全新的副本目录，不覆盖已有内容")
    if baseline_dir is not None:
        require(
            task == "review" and source is not None and missing is None and loss == "merge",
            "已有旧版目录只用于 review，需要原件且不能指定缺页或故障工序",
        )
    if source is None:
        originals = dict(sorted(SAMPLE.items()))
    else:
        src = directory(source)
        require(root != src and src not in root.parents, "副本不能放在原件目录内")
        originals = pages(src)
    require(originals, "原件目录内没有页面")
    if baseline_dir is not None:
        old = directory(baseline_dir)
        require(old not in root.parents and root != old, "副本不能放在旧版目录内")
        baseline = pages(old)
    else:
        names = [PurePosixPath(path).name for path in originals]
        duplicates = [p for p in originals if names.count(PurePosixPath(p).name) > 1]
        require(duplicates, "需要至少两个不同目录下的同名页面，或给 review 指定 --baseline")
        if missing is None:
            missing = duplicates[0]
        require(missing in duplicates, "缺页必须来自同名页面组")
        baseline = {p: b for p, b in originals.items() if p != missing}
    job: Data = {
        "format": 1,
        "id": uuid4().hex,
        "task": task,
        "catalog": stamp(definition(task)),
        "mode": MODES[task][0],
        "budget": limit,
        "missing": missing,
        "source": identity(originals),
        "index": index(originals),
        "baseline": identity(baseline),
        "links": links(originals),
        "start": "supplied" if baseline_dir is not None else "example",
    }

    root.mkdir()
    for folder in ("scratch", "inbox", "results", "void"):
        (root / folder).mkdir()
    write_new(root / ".owner", b"1")
    make_pages(root / "original", originals)
    make_pages(root / "baseline", baseline)
    if task == "packing":
        # Actual collection material, possibly missing the page. The planner
        # never receives the fixture loss or observes these files directly.
        stored = baseline if loss == "collect" else originals
        make_pages(root / "cache", stored)
        (root / "traces").mkdir()
        traces = {}
        for i, op in enumerate(("collect", "merge")):
            rows = baseline if LOSSES.index(loss) <= i else originals
            trace = {"job": job["id"], "stage": op, "paths": index(rows)}
            put_record(root, root / "traces" / (op + ".json"), trace)
            traces[op] = stamp(trace)
        job["traces"] = traces
        job["cache"] = identity(stored)
    put_record(root, root / "job.json", job)
    journal.create(root, job)
    return root
