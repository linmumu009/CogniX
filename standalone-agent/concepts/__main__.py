"""Offline CLI. A human or a test harness supplies independent readings."""

from __future__ import annotations

import argparse
from io import TextIOWrapper
import json
from pathlib import Path
import sys
from typing import Any

from decision_agent.model import parse_json
from inquiry.records import check

from .agent import Book
from .episode import Episode
from .handoff import derive, recover
from .history import import_reviews
from .machines import Data, programs

ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = ROOT / "examples/concepts"


def read(path: Path) -> Any:
    return parse_json(
        sys.stdin.read() if str(path) == "-" else path.read_text(encoding="utf-8-sig")
    )


def show(x: Any) -> str:
    return json.dumps(x, ensure_ascii=False, sort_keys=True)


def recorded(path: Path | None) -> list[Data]:
    raw = read(path) if path else []
    # A previous --json report is convenient for restarts. Ignore every
    # derived claim in it and reproduce all actions from the original input.
    if isinstance(raw, dict):
        raw = raw.get("receipts")
    check(isinstance(raw, list), "需要回执数组或带有 receipts 的上次报告")
    return raw


def arguments() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="第五阶段 C · 离线形成规则并检验迁移")
    modes = p.add_subparsers(dest="mode", required=True)
    proof = modes.add_parser("handoff", help="从已核验的交接中推导一位记号的计算规则")
    proof.add_argument("tasks", nargs="*", type=Path)
    exercise = proof.add_mutually_exclusive_group()
    exercise.add_argument("--word", help="为一个完整二值输入计算交接记号")
    exercise.add_argument("--recover", help="用 ? 标明唯一缺项的位置，另给 --tag")
    proof.add_argument("--tag", type=int, choices=[0, 1])
    proof.add_argument("--json", action="store_true")
    train = modes.add_parser("learn", help="逐批读入历史复核，查看候选与首次跨任务验证")
    train.add_argument("records", type=Path, nargs="?", default=EXAMPLES / "past.json")
    play = modes.add_parser("inspect", help="决定优先检查哪一项，或凭本次读数交付")
    play.add_argument("task", type=Path, nargs="?", default=EXAMPLES / "new.json")
    env = play.add_mutually_exclusive_group()
    env.add_argument("--book", type=Path, help="以前保存的经验记录")
    env.add_argument("--past", type=Path, help="从历史完整复核构建经验")
    cycle = modes.add_parser("run", help="先验收，再按单独授权自主研究，默认不追加实验")
    cycle.add_argument("task", type=Path, nargs="?", default=EXAMPLES / "new.json")
    cycle.add_argument("--book", type=Path)
    cycle.add_argument("--widths", nargs="+", type=int, help="允许控制的输入长度")
    cycle.add_argument("--research-budget", type=int, default=0, help="独立研究额度")
    for entry in (play, cycle):
        entry.add_argument("--receipts", type=Path, help="从回执数组或上次 JSON 报告重新核对")
        entry.add_argument("--see", nargs="+", type=int, choices=[0, 1], help="按提问顺序追加模拟回执")
    undo = modes.add_parser("revoke", help="撤销指定历史任务并停用其验收口径的经验")
    undo.add_argument("book", type=Path)
    undo.add_argument("scope")
    plan = modes.add_parser("propose", help="从当前经验提出独立的受控实验，不执行读取")
    plan.add_argument("book", type=Path)
    plan.add_argument("criterion")
    plan.add_argument("scope", help="新实验的唯一标识")
    plan.add_argument("--widths", nargs="+", type=int, required=True, help="允许控制的输入长度")
    plan.add_argument("--budget", type=int, required=True, help="实验单独可用的观察额度")
    plan.add_argument("--json", action="store_true")
    for cmd in (train, play, undo, cycle):
        cmd.add_argument("--save", type=Path, help="只写入不存在的新记录文件")
        cmd.add_argument("--json", action="store_true")
    return p


def run(ns: argparse.Namespace) -> Data:
    if ns.mode == "handoff":
        tasks = ns.tasks or [EXAMPLES / "two.json", ROOT / "examples/inquiry/remember.json"]
        cards = [read(f) for f in tasks]
        check(all(isinstance(t, dict) for t in cards), "交接材料必须为对象")
        out = derive(cards)
        check((ns.recover is None) == (ns.tag is None), "--recover 与 --tag 需要一起使用")
        if ns.word is not None or ns.recover is not None:
            check(out["status"] == "certified", "尚未验证此规则")
            m = next(p for p in programs() if p.key == out["program"]["id"])
            if ns.word is not None:
                check(bool(ns.word), "输入不能为空")
                out["tag"] = m.run(ns.word)
            else:
                out["recovery"] = recover(m, ns.recover, ns.tag)
        return out
    book = Book.load(read(ns.book)) if getattr(ns, "book", None) else Book()
    if ns.mode == "propose":
        return book.propose(ns.criterion, ns.scope, ns.widths, ns.budget)
    if ns.mode == "run":
        episode = Episode(
            book,
            read(ns.task),
            widths=ns.widths,
            budget=ns.research_budget,
            receipts=recorded(ns.receipts),
        )
        for value in ns.see or ():
            state = episode.decide()
            check(state["status"] == "ask", "当前不能再提交读数")
            episode.receive({"ticket": state["question"]["ticket"], "value": value})
        out = episode.result()
        if ns.save:
            book = episode.completed()
    elif ns.mode == "learn":
        out = {"reviews": import_reviews(book, read(ns.records))}
    elif ns.mode == "revoke":
        book.revoke(ns.scope)
        out = {"revoked": ns.scope}
    else:
        if ns.past:
            import_reviews(book, read(ns.past))
        session = book.start(read(ns.task), recorded(ns.receipts))
        for value in ns.see or ():
            snap = session.decide()
            check(snap["status"] == "ask", "当前不能再提交读数")
            session.receive({"ticket": snap["question"]["ticket"], "value": value})
        out = session.result()
        if ns.save:
            book.commit(session)
    if ns.save:
        with ns.save.open("x", encoding="utf8", newline="\n") as dest:
            dest.write(show(book.export()) + "\n")
        out["saved"] = str(ns.save)
    return out


def display(out: Data) -> str:
    lines = []
    states = {
        "forming": "积累证据",
        "ambiguous": "仍有歧义",
        "proposed": "候选，尚未通过新任务复核",
        "tested": "通过跨任务复核",
        "empty": "无可用经验",
        "unexplained": "当前表达能力不足",
    }
    if "experiments" in out:
        if "delivery" in out:
            lines.append(display(out["delivery"]))
        for trial in out["experiments"]:
            report = trial["report"]
            lines.append(f"独立实验　{report['spent']} 次，{states[report['next_memory']['state']]}")
        lines.append(f"研究已用 {out['research_spent']}，剩余 {out['research_remaining']}")
        if out["status"] == "ask":
            q = out["question"]
            if out["channel"] == "research":
                lines.append("下一项独立实验　" + q["input"])
            else:
                lines.append("本次验收先核对　" + q["item"])
            lines.append(f"花费 {q['cost']}。可在 --see 后按顺序模拟 0 或 1。")
        elif out["status"] == "settled":
            lines.append("本轮结束　" + states[out["memory"]["state"]])
            if out["memory"]["research_paused"]:
                lines.append("暂停付费研究，等待新任务提供支持或独立完整复核。")
        else:
            lines.append("未发起核对　" + out["status"])
    elif "sources" in out:
        lines.append(f"从 {len(out['sources'])} 组交接中保留 {out['fits']} 种解释，最小的有 {out['simplest']} 种。")
        if "program" in out:
            m = out["program"]
            lines.append("从状态 0 开始，逐列读取输入。")
            for i, (a, b) in enumerate(m["next"]):
                lines.append(f"  状态 {i}　读 0 转到 {a}，读 1 转到 {b}，结束时记 {m['output'][i]}。")
            if out["proof"]["all_widths"]:
                lines.append("已证明任意长度下，已知缺失位置且只缺一列时，记号可以区分两种补全。")
            else:
                lines.append("规则有反例　" + show(out["proof"]))
            if "tag" in out:
                lines.append(f"应保留 {out['tag']}")
            if "recovery" in out:
                lines.append("恢复结果　" + show(out["recovery"]))
        else:
            lines.append("暂不采用　" + show(out.get("research", out["status"])))
    elif "initial_memory" not in out and "status" in out:
        if out["status"] == "propose":
            why = "检验已有候选" if out["purpose"] == "validate" else "区分不同候选"
            lines.append(f"{why}，需独立额度 {out['cost']}。")
            if "disagreement" in out:
                lines.append("分歧　" + show(out["disagreement"]))
            if "predictions" in out:
                lines.append("预先预测　" + show(out["predictions"]))
            lines.append("可用于 inspect 的题面　" + show(out["task"]))
        else:
            lines.append("不追加实验　" + show(out))
    elif "reviews" in out:
        for r in out["reviews"]:
            m = r["next_memory"]
            lines.append(
                f"{r['scope']}　完整核对 {r['spent']} 项　{states[m['state']]}　"
                + m.get("program", {}).get("id", "")
            )
            if "research" in m:
                lines.append("  研究方向　" + show(m["research"]))
    elif "revoked" in out:
        lines.append(f"已在本次记录中撤销 {out['revoked']}，清空同一验收口径的推断。")
    else:
        lines.append(f"{out['scope']}　{out['criterion']}　已花 {out['spent']}，剩余 {out['remaining']}")
        mem = out["initial_memory"]
        lines.append("旧经验　" + states[mem["state"]] + "　" + mem.get("program", {}).get("id", ""))
        if out["readings"]:
            lines.append("本次实测　" + show(out["readings"]))
        b = out["binding"]
        if b["state"] in ("competing", "rebound"):
            lines.append("旧用法已失效。仍可能应忽略其中一列　" + "、".join(b["possible_omissions"]))
        if b["state"] == "withdrawn":
            lines.append("所有允许的旧用法都有反证，停止迁移。")
        if out["status"] == "ask":
            q = out["question"]
            reasons = {
                "detail": "完整审查",
                "reuse": "旧规则建议",
                "adapt": "修正用法后建议",
                "local": "仅用当前任务判断",
                "unmodeled": "暂无可用规律",
            }
            lines.append(f"{reasons[q['method']]}　先核对「{q['item']}」，花费 {q['cost']}。")
            lines.append("可在 --see 后按顺序模拟 0 或 1。")
        elif out["status"] == "settled":
            lines.append("结论　" + show(out["answer"]) + "　依据　" + "、".join(out["evidence"]))
            if out["next_memory"]["state"] == "unexplained":
                lines.append("当前程序范围无法同时解释　" + "、".join(out["next_memory"]["conflict"]))
        else:
            lines.append(
                "无法保证完成　"
                + (
                    "禁读 " + "、".join(out["unavailable"])
                    if "unavailable" in out
                    else f"还差 {out['short']}"
                )
            )
    if "saved" in out:
        lines.append("保存到 " + out["saved"])
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if isinstance(stream, TextIOWrapper) and not stream.isatty():
            stream.reconfigure(encoding="utf8")
    ns = arguments().parse_args(argv)
    try:
        result = run(ns)
        print(
            json.dumps(result, indent=2, ensure_ascii=False, sort_keys=True)
            if ns.json
            else display(result)
        )
    except (ValueError, OSError) as e:
        print(f"无法执行　{e}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
