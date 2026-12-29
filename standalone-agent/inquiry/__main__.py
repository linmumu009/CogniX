"""Inspect a public task. A human or a separate test environment supplies replies."""

from __future__ import annotations

import argparse
import json
from io import TextIOWrapper
from pathlib import Path
import sys

from decision_agent.model import parse_json

from .agent import inquire, replay
from .records import Data

EXAMPLES = Path(__file__).resolve().parents[1] / "examples" / "inquiry"
STATUS = {
    "gap": "发现缺口",
    "enough": "在所给记录和要求内够用",
    "split": "一位记号就够",
    "impossible": "一位记号不够",
    "ask": "建议观察",
    "settled": "目标已确定",
    "conflict": "证据与前提冲突",
    "blocked": "缺少可用观察",
    "unknown": "尚不能确认",
    "over_budget": "预算不足",
    "localized": "已找到只差一个字段的反例",
}
KINDS = {
    "rule": "改判",
    "representation": "保留区别",
    "observation": "补观察",
    "capability": "增加行动",
    "review": "补验收",
}


def display(data: Data) -> str:
    def show(x: object) -> str:
        return json.dumps(x, ensure_ascii=False)

    def equation(terms: list[list[str]]) -> str:
        return " 且 ".join(" ".join(t) for t in terms)

    lines = [f"{data['scope']}　{STATUS[data['status']]}"]
    if "remaining" in data:
        lines.append(f"已用 {data['spent']}，剩余 {data['remaining']}")
    for entry in data["history"]:
        old = entry["before"]["question"]
        x = old["input"]
        lines.append(
            f"  已问 {x if len(x) <= 40 else old['text']} → {entry['reply']}，花费 {old['cost']}"
        )
    if "errors" in data:
        lines.append(f"复核 {data['coverage']} 条。当前、按视图最优、按原始输入最优、逐条最优的错误数")
        lines.append("  " + " → ".join(map(str, data["errors"])))
    for q in data.get("questions", []):
        ids = (
            q.get("records")
            or q.get("failed_before")
            or [ref for g in q.get("groups", []) for ref in g["records"]]
        )
        gap = f"（{q['gap']} 次）" if "gap" in q else ""
        lines.append(f"  {KINDS[q['kind']]}{gap}　{q['text']}  见 {'、'.join(ids)}")
    if "conflicts" in data:
        lines.append(f"核查 {data['contexts']} 种交接现场，发现 {len(data['conflicts'])} 组冲突。")
        for conflict in data["conflicts"][:3]:
            missing = "、".join(conflict["lost"]) or "无"
            lines.append(f"  缺项 {missing}，{'、'.join(conflict['records'])} 不能用同一记号。")
    if "premise" in data:
        assumptions = {
            "open": "不保证候选能覆盖所有情况",
            "at-most-two": "至多两个开关影响结果",
            "comparisons+and": "单个比较或两个比较同时成立",
        }
        lines.append("适用前提　" + assumptions[data["premise"]])
    if "single" in data:
        lines.append(f"符合记录的单比较规律 {data['single']} 种，允许组合后共 {data['expanded']} 种。")
    if "refutation" in data:
        lines.append("  不能同时解释的旧记录　" + "、".join(data["refutation"]))
    if "withdrawn" in data:
        w = data["withdrawn"]
        lines.append(f"撤回只需补看{'、'.join(w['add'])}的猜想。{' 和 '.join(w['pair'])} 在该视图相同，验收却不同。")
    if data.get("minimum"):
        lines.append(f"保证回答目标还需至少 {data['minimum']}，缺口 {data.get('short', 0)}。")
    if "reason" in data:
        lines.append("  " + data["reason"])
    if "contrast" in data:
        c = data["contrast"]
        for x, v in zip(c["pair"], c["results"]):
            lines.append(f"  {x}　验收选择 {c['labels'][v]}")
    q = data.get("question") or data.get("research")
    if q:
        if "research" in data:
            lines.append("保留研究方向，不追加观察。")
        lines.append(q["text"])
        if "records" in q:
            lines.append("  需要复核的记录　" + "、".join(q["records"]))
        if "target" in q and "alternatives" not in q:
            lines.append("  待核实　" + "、".join(q.get("required", [q["target"]])))
        if "input" in q and "ticket" not in q and data["task"] == "review":
            lines.append("  输入　" + q["input"])
        if "labels" in q:
            lines.append(
                f"  0 代表 {q['labels'][0]}，1 代表 {q['labels'][1]}，原记录 {' 与 '.join(q['pair'])}"
            )
        if "tags" in q:
            for bit in (0, 1):
                lines.append(f"  记 {bit}　" + "、".join(x for x, v in q["tags"].items() if v == bit))
        if "alternatives" in q:
            lines.append("  两种解释在目标 " + q["target"] + " 上的分歧")
            for expr, result in zip(q["alternatives"], q["predictions"]):
                lines.append(f"  {equation(expr)}　预测 {result}")
            lines.append("  能分开这两项预测的输入　" + "、".join(q["separating"]))
            if "permitted" in q:
                lines.append("  其中获准观察的输入　" + "、".join(q["permitted"]))
        if "input" in q and data["task"] == "screen":
            lines.append("  输入　" + q["input"])
        if "branches" in q:
            for bit, branch in q["branches"].items():
                if isinstance(branch, dict):
                    if "pair" in branch:
                        after = "对照 " + " 与 ".join(branch["pair"])
                    else:
                        after = (
                            "继续问 " + branch["next"]
                            if "next" in branch
                            else show(branch.get("answer", branch.get("fixes")))
                        )
                    lines.append(f"  若读到 {bit}　{after}，后续最坏费用 {branch['remaining_cost']}")
                else:
                    meaning = {
                        "contrast": "保留相反结果，供后续定位",
                        "continue": "保留读数，继续检查覆盖",
                        "withdraw": "撤回两列解释",
                        "right": "检查后半差别",
                        "left": "检查前半差别",
                    }
                    lines.append(f"  若读到 {bit}　{meaning[branch]}")
        if "ticket" in q:
            lines.append(f"本次价格 {q['cost']}。只模拟回答，可在原命令的 --see 后追加 0 或 1。")
    if "answer" in data:
        lines.append("目标结果　" + show(data["answer"]))
    if "candidate" in data:
        lines.append("待核实的解释　" + show(data["candidate"]))
    return "\n".join(lines)


def load(path: Path) -> object:
    return parse_json(
        sys.stdin.read() if str(path) == "-" else path.read_text(encoding="utf-8-sig")
    )


def main(args: list[str] | None = None) -> int:
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if isinstance(stream, TextIOWrapper) and not stream.isatty():
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="根据公开记录找缺口，提出可复核的问题。纯离线。")
    parser.add_argument(
        "task",
        type=Path,
        nargs="?",
        default=EXAMPLES / "columns.json",
        help="任务 JSON，- 表示标准输入。默认使用三列例题",
    )
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--see", nargs="+", type=int, choices=[0, 1], help="模拟顺序读数")
    group.add_argument("--receipts", type=Path, help="按问题票据复核 JSON 回执数组")
    parser.add_argument("--json", action="store_true", help="包含每项提问前的判断与票据")
    ns = parser.parse_args(args)
    try:
        task = load(ns.task)
        if not isinstance(task, dict):
            raise ValueError("任务应为对象")
        if ns.receipts:
            receipts = load(ns.receipts)
            if not isinstance(receipts, list):
                raise ValueError("回执应为数组")
            data = replay(task, receipts)
        else:
            data = inquire(task, ns.see or ())
    except (OSError, ValueError) as exc:
        print(f"无法复核　{exc}", file=sys.stderr)
        return 2
    print(
        json.dumps(data, ensure_ascii=False, sort_keys=True, indent=2) if ns.json else display(data)
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
