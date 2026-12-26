"""Offline decisions with an optional, single CogniX model consultation."""

from __future__ import annotations

import argparse
import json
import sys
from io import TextIOWrapper
from pathlib import Path
from typing import Any

from .model import Problem, parse_json
from .planner import Limits
from .session import Session


def replay(session: Session, file: Path) -> None:
    with file.open(encoding="utf-8-sig") as events:
        for number, line in enumerate(events, 1):
            if not line.strip():
                continue
            try:
                session.apply(parse_json(line))
            except ValueError as error:
                raise ValueError(f"{file}:{number}: {error}") from error


def _names(items: list[str]) -> str:
    return "、".join(items) or "无"


def describe(result: dict[str, Any]) -> str:
    status = result["status"]
    b = result["budget"]
    lines = [
        f"范围 {result['scope']}   修订 {result['revision']}   "
        f"总额 {b['limit']}   已用 {b['spent']}   预留 {b['reserved']}   可用 {b['available']}",
        f"仍可能为 {_names(result['cases'])}   已有事实 {_names(result['facts'])}",
    ]
    for goal, info in result["goals"].items():
        label = {
            "supported": "满足",
            "unknown": "证据不足",
            "refuted": "有反证",
            "disputed": "依据相互冲突",
            "conflict": "记录有冲突",
            "pending": "受未决尝试影响",
        }[info["judgment"]]
        if info.get("counterevidence"):
            label += "（" + " 或 ".join(_names(p) for p in info["counterevidence"]) + "）"
        if info.get("answer"):
            label += f"（{info['answer']}）"
        if "missing_any_of" in info:
            label += "，尚缺 " + " 或 ".join(_names(p) for p in info["missing_any_of"])
        lines.append(f"  {goal}　{label}")
    if status == "deliver":
        lines.append("可以交付。所有当前要求都有依据。")
    elif status == "act":
        lines.append(f"下一步 {result['choice']}   最坏还需 {result['minimum']}   余量 {result['slack']}")
        lines.append(f"可保证的首步　{_names(result['feasible'])}")
        for label, branch in result["options"][result["choice"]]["outcomes"].items():
            after = branch["next"] or "交付"
            lines.append(f"  收到「{label}」后 {after}，可用 {branch['available']}，还需 {branch['needed']}")
    elif status == "over_budget":
        lines.append(f"不能保证交付。最坏至少需要 {result['minimum']}，尚差 {-result['slack']}。")
    elif status == "no_strategy":
        lines.append("当前可用能力下没有保证完成的方案。增加额度也不足以解决。")
    elif status == "unknown":
        lines.append(f"搜索达到上限 {result['limit']}，尚不能判定。")
    elif status == "reserved":
        lines.append(f"尝试 {result['pending']} 已预留，尚未派发。")
    elif status == "reconcile":
        lines.append(f"先核实原尝试 {result['pending']}，不能重发或宣告完成。")
    elif status == "conflict":
        lines.append(f"依据冲突，冻结决定。{result['conflict']}")
    reasons = {"missing": "缺少", "present": "已有", "permissions": "未获许可", "unverified": "未核实"}
    for key, row in result.get("options", {}).items():
        if row["status"] == "feasible":
            continue
        if row["status"] == "blocked":
            reason = "，".join(reasons[k] + " " + _names(v) for k, v in row["because"].items())
        else:
            witness = row["witness"]
            branch = row["outcomes"][witness]
            reason = f"可能收到「{witness}」，未排除 {_names(branch['cases'])}。"
            if row["minimum"] is None:
                reason += "无法保证完成"
            else:
                reason += f"最坏共需 {row['minimum']}，差 {-row['slack']}"
        lines.append(f"  暂不选 {key}　{reason}")
    need = result.get("observation")
    if need and need["status"] == "analyzed":
        lines.append(f"假设增加一次纯观察，扣费后可用 {need['remaining']}。")
        for group in need["minimal_blockers"]:
            lines.append(f"  任何一种读数都不能同时保留 {_names(group)}")
        if not need["minimal_blockers"]:
            lines.append("  即使这次观察没有带来新信息，也仍能完成。")
        elif need["binary_example"]:
            lines.append("  二值观察示例　" + " / ".join(_names(g) for g in need["binary_example"]))
        elif need["minimal_blockers"]:
            lines.append("  没有满足条件的二值划分。")
    elif need:
        lines.append("无法分析额外观察，请检查预算与搜索上限。")
    return "\n".join(lines)


def advance(session: Session, index: int, label: str) -> dict[str, Any]:
    """One synthetic receipt for exactly the chosen step, never for an arbitrary tool."""
    decision = session.decide()
    action = decision["choice"]
    if action is None:
        raise ValueError(f"no further action ({decision['status']})")
    key = f"sim-{index}"
    session.begin(key, action)
    session.receive(key, session.problem.scope, label)
    return {"action": action, "label": label, "available": session.available}


def main() -> int:
    # Windows uses the locale codepage for redirected streams, even when the
    # terminal itself is Unicode. Keep the wire format portable under python -I.
    for stream in (sys.stdout, sys.stderr, sys.stdin):
        if isinstance(stream, TextIOWrapper) and not stream.isatty():
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="在有限条件内选择可保证完成的行动。只推演，不执行工具。")
    default = Path(__file__).resolve().parents[1] / "examples" / "packing.json"
    parser.add_argument(
        "problem",
        nargs="?",
        default=default,
        type=Path,
        help="任务 JSON，省略时使用打包器示例",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--events", type=Path, help="逐条重放 JSONL 中的受信事件")
    mode.add_argument("--see", nargs="+", metavar="LABEL", help="依次提供模拟回执")
    mode.add_argument("--interactive", action="store_true", help="逐步选择模拟回执")
    parser.add_argument("--json", action="store_true", help="输出完整 JSON")
    parser.add_argument("--proof", action="store_true", help="输出带完整状态图的 JSON")
    parser.add_argument("--read-cost", type=int, help="假想一次额外纯观察的成本")
    parser.add_argument("--max-states", type=int, default=Limits().states)
    parser.add_argument("--max-transitions", type=int, default=Limits().transitions)
    advisor = parser.add_mutually_exclusive_group()
    advisor.add_argument("--cognix", action="store_true", help="用桌面端连接请求一次编号化的行动建议，可能计费")
    advisor.add_argument("--cognix-info", action="store_true", help="只检查当前桌面 API 连接，不请求模型")
    parser.add_argument(
        "--connection", nargs=2, metavar=("PROVIDER", "MODEL"), help="明确选定已保存的供应商 ID 和模型 ID"
    )
    args = parser.parse_args()
    if args.connection and not (args.cognix or args.cognix_info):
        parser.error("--connection 需要 --cognix 或 --cognix-info")
    if args.cognix_info:
        if args.interactive or args.events or args.see or args.proof or args.read_cost is not None:
            parser.error("--cognix-info 只检查连接")
        from .cognix import describe_connection, inspect_connection

        info = inspect_connection(args.connection)
        print(json.dumps(info, ensure_ascii=False) if args.json else describe_connection(info))
        return 3 if info["status"] == "error" else 0
    if args.interactive and (args.json or args.proof):
        parser.error("交互模式仅用于终端")
    if args.read_cost is not None and args.read_cost <= 0:
        parser.error("--read-cost 需要正整数")
    try:
        raw = parse_json(args.problem.read_text(encoding="utf-8-sig"))
        session = Session(Problem.read(raw), Limits(args.max_states, args.max_transitions))
        if args.events:
            replay(session, args.events)
        trace = [advance(session, i, label) for i, label in enumerate(args.see or (), 1)]
        consult = args.cognix
        exit_code = 0
        while True:
            result = session.decide(proof=args.proof, read_cost=args.read_cost)
            if consult:
                from .cognix import describe_connection, propose

                consult = False
                proposal = propose(session.problem, session.state, result, args.connection)
                result["cognix"] = proposal
                if proposal["status"] == "error":
                    exit_code = 3
                if not (args.json or args.proof):
                    print(describe_connection(proposal))
            if args.json or args.proof:
                result["simulation"] = trace
                print(json.dumps(result, ensure_ascii=False, indent=2))
                return exit_code
            for step in trace:
                print(f"{step['action']} → {step['label']}，余 {step['available']}")
            print(describe(result))
            if not args.interactive or result["status"] != "act":
                return exit_code
            labels = list(result["options"][result["choice"]]["outcomes"])
            print("   ".join(f"{i}. {t}" for i, t in enumerate(labels, 1)))
            while True:
                answer = input("输入回执编号，直接回车结束推演 > ").strip()
                if not answer:
                    return exit_code
                if answer in {str(j) for j in range(1, len(labels) + 1)}:
                    break
            advance(session, len(result["attempts"]) + 1, labels[int(answer) - 1])
            print()
    except (OSError, ValueError, RecursionError) as error:
        print(f"输入错误　{error}", file=sys.stderr)
        return 2
    except (EOFError, KeyboardInterrupt):
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
