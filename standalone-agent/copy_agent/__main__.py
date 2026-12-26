"""Command line for a bounded, local document-copy experiment."""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
from io import TextIOWrapper
from pathlib import Path

from .engine import INVALIDATE, acknowledge, invalidate, revise, run
from .files import Busy, Data, Refusal, require
from .materials import LOSSES, MODES, prepare
from .planning import NAMES

CRASH_EXIT = 86
PHASES = (
    "before",
    "reserved",
    "sent",
    "accepted",
    "writing",
    "ready",
    "effect",
    "recorded",
    "commit-reserve",
    "commit-send",
    "commit-receipt",
)


def crash_site(value: str) -> str:
    op, _, phase = value.partition(":")
    if (op in NAMES and phase in PHASES) or value in (
        "build:retired",
        "deliver:before",
        "deliver:recorded",
        "deliver:commit",
    ):
        return value
    raise argparse.ArgumentTypeError("未知的中断位置，示例 build:effect 或 apply:sent")


def execute(args: argparse.Namespace) -> Data:
    if args.command == "init":
        folder = prepare(
            args.folder,
            task=args.task,
            source=args.source,
            missing=args.missing,
            loss=args.loss,
            budget=args.budget,
            baseline_dir=args.baseline,
        )
        return run(folder, steps=0)
    if args.command == "revise":
        return revise(args.folder, args.base, args.mode)
    if args.command == "invalidate":
        return invalidate(args.folder, args.group)
    if args.command == "ack":
        return acknowledge(args.folder, args.attempt)
    if args.command == "status":
        return run(args.folder, steps=0)

    def hook(op: str, phase: str) -> None:
        if args.crash == f"{op}:{phase}":
            # No finally blocks or cleanup. Experiments restart in a new process.
            os._exit(CRASH_EXIT)

    require(args.command == "run", "未知命令")
    return run(args.folder, steps=args.steps, query=not args.no_query, hook=hook)


def describe(result: Data) -> str:
    state = {
        "act": "可继续",
        "ready": "待交付",
        "reserved": "已预留",
        "reconcile": "原尝试待核实",
        "deliver": "已交付",
        "blocked": "未获放行",
        "conflict": "现场或记录冲突",
        "no_strategy": "现有条件下无法保证完成",
        "over_budget": "额度不足",
        "unknown": "尚无法判断",
        "revised": "已修订",
        "expired": "已撤回证据",
        "stopped": "已停止",
        "busy": "执行者正在工作",
    }
    lines = [state[result["status"]]]
    if "reason" in result:
        lines.append(result["reason"])
    if "budget" not in result:
        return "\n".join(lines)
    b = result["budget"]
    lines.append(
        f"任务 {result['task']}  模式 {result['mode']}  修订 {result['revision']}  "
        f"已用 {b['spent']}  预留 {b['reserved']}  剩余 {b['available']}"
    )
    for a in result["attempts"]:
        lines.append(f"  {a['id']}  {NAMES[a['op']]}  {a['status']}  {a.get('label','')}".rstrip())
    for key, goal in result.get("goals", {}).items():
        label = "通过" if goal["met"] else "待核实"
        lines.append(f"{key}  {label}  {goal.get('answer') or ''}".rstrip())
    if result.get("choice"):
        lines.append(f"下一步  {NAMES[result['choice']]}")
    if result.get("status") == "over_budget":
        lines.append(f"还需 {result['minimum']}，差 {-result['slack']}")
    if result.get("expired") or result.get("stale"):
        lines.append("失效证据  " + "、".join(result["expired"] + result.get("stale", [])))
    if "edits" in result:
        for action, label in (("add", "补入"), ("replace", "修正"), ("remove", "移出副本")):
            for name in result["edits"][action]:
                lines.append(f"{label}  {name}")
    for effect in result["effects"]:
        if effect["effect"] == "applied":
            lines.append(f"原提交 {effect['id']} 在修订 {effect['applied_revision']} 已生效")
        else:
            lines.append(f"原提交 {effect['id']} 被阻止，已确认不会再生效")
    for field, name in (("directory", "候选"), ("diff", "差异"), ("live", "副本内已应用")):
        if field in result:
            lines.append(f"{name}  {result[field]}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if isinstance(stream, TextIOWrapper) and not stream.isatty():
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(prog="copy", description="在独立的受控副本中修复和核验 Markdown 手册。")
    subs = parser.add_subparsers(dest="command", required=True)
    descriptions = {
        "init": "从内置样本或指定文档树创建新实验目录",
        "run": "自主执行或从持久记录继续",
        "status": "只检查当前状态，不结清在途操作",
        "revise": "按修订号更改委托",
        "invalidate": "撤销已取得或在途的某组报告",
        "ack": "核对一份重复回执",
    }
    for command, help_text in descriptions.items():
        cmd = subs.add_parser(command, help=help_text, description=help_text)
        cmd.add_argument("folder", type=Path, help="独立实验目录")
        cmd.add_argument("--json", action="store_true", help="机器可读的结果")
        if command == "init":
            cmd.add_argument("--task", choices=list(MODES), default="packing")
            cmd.add_argument("--budget", type=int)
            cmd.add_argument("--source", type=Path, help="只读的 Markdown 原件目录")
            cmd.add_argument("--baseline", type=Path, help="review 的已有旧版目录，只读取，与 --source 配合")
            cmd.add_argument("--missing", help="选择要从旧包中移除的同名页的相对路径")
            cmd.add_argument("--loss", choices=LOSSES, default="merge", help="仅影响初始旧构建的工序")
        elif command == "run":
            cmd.add_argument("--steps", type=int, help="最多经过多少个操作或恢复边界")
            cmd.add_argument("--no-query", action="store_true", help="模拟原尝试查询不可用")
            cmd.add_argument("--crash", type=crash_site, help="故障注入，强制退出进程，例如 apply:effect")
        elif command == "revise":
            cmd.add_argument("--base", type=int, required=True, help="期望的当前修订号")
            cmd.add_argument(
                "mode", choices=sorted({name for modes in MODES.values() for name in modes})
            )
        elif command == "invalidate":
            cmd.add_argument("group", choices=sorted(INVALIDATE))
        elif command == "ack":
            cmd.add_argument("attempt", help="已结清的尝试编号")
    args = parser.parse_args(argv)
    try:
        result = execute(args)
    except Busy as busy:
        result = {"status": "busy", "reason": str(busy), "delivered": False}
    except (
        OSError,
        ValueError,
        KeyError,
        TypeError,
        Refusal,
        sqlite3.Error,
        RecursionError,
    ) as err:
        message = str(err) if isinstance(err, Refusal) else "无法核实委托、输入文件或记录，请检查目录和格式"
        result = {"status": "conflict", "reason": message, "delivered": False}
    print(json.dumps(result, ensure_ascii=False, indent=2) if args.json else describe(result))
    return 2 if result["status"] in {"busy", "conflict"} else 0


if __name__ == "__main__":
    raise SystemExit(main())
