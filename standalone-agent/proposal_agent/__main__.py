"""Command line for the controlled proposal experiments."""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from io import TextIOWrapper
from pathlib import Path

from copy_agent.files import Data, Refusal, directory, record

from .study import SUITES, execute, start


def perform(args: argparse.Namespace) -> Data:
    if args.command == "init":
        return start(args.folder, args.suite, args.seed)
    if args.command == "run":
        return execute(args.folder, live=args.cognix, allowance=args.requests)
    file = directory(args.tape.parent) / args.tape.name
    tape = record(file.parent, file)
    if not args.folder.exists():
        manifest = tape["manifest"]
        start(args.folder, manifest["suite"], manifest["seed"], version=manifest["version"])
    return execute(args.folder, replay=tape)


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if isinstance(stream, TextIOWrapper) and not stream.isatty():
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(prog="study", description="模型只提案，本地检查实验预期、反证和修法。")
    cmds = parser.add_subparsers(dest="command", required=True)
    for verb, help_text in {
        "init": "冻结一组新任务",
        "run": "运行或恢复同一实验",
        "replay": "在新目录离线复验已保存提案",
    }.items():
        cmd = cmds.add_parser(verb, help=help_text)
        cmd.add_argument("folder", type=Path)
        if verb == "init":
            cmd.add_argument("--seed", type=int, required=True)
            cmd.add_argument("--suite", choices=list(SUITES), default="pilot")
        elif verb == "run":
            cmd.add_argument("--cognix", action="store_true", help="使用当前桌面 API 连接，可能产生费用")
            cmd.add_argument("--requests", type=int, default=1, help="本次最多新增的请求数，受总上限限制")
        else:
            cmd.add_argument("--tape", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        result = perform(args)
    except (
        OSError,
        Refusal,
        KeyError,
        IndexError,
        ValueError,
        TypeError,
        RecursionError,
        sqlite3.Error,
    ) as error:
        result = {
            "status": "conflict",
            "message": str(error) if isinstance(error, Refusal) else "无法验证本次委托或输入材料",
        }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return {"passed": 0, "frozen": 0, "paused": 3, "incomplete": 4}.get(result["status"], 2)


if __name__ == "__main__":
    raise SystemExit(main())
