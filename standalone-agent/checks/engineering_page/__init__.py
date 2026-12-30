"""Read-only offline explorer of the archived engineering study."""

from __future__ import annotations

import base64
from difflib import unified_diff
from hashlib import sha256
import json
from pathlib import Path

from checks.engineering.analysis import ARMS
from checks.engineering.audit import records
from checks.engineering.design import SUMMARY, RECEIPTS, SEAL, FAMILY, scopes
from checks.engineering.ledger import check, text_hash, locked
from checks.engineering.origins import snapshot
from checks.engineering_review.review import RESULT, outputs, independent_lines
from engineering.workspace import revision
from checks.engineering_diagnosis import DEST
from checks.engineering_edges import DEST as EDGES
from engineering.runner import Data

HERE = Path(__file__).resolve().parent
PAGE = HERE.parents[1] / "ENGINEERING.html"

JOBS = {
    "race": ("预测竞态", "同一个对象被重复提交时，只允许最新预测进入输入框。"),
    "search": ("搜索缓存", "修复跨查询复用的搜索缓存，保留不变查询的检查点。"),
    "queue": ("队尾迁移", "同时修改渲染端和桌面端，维护排队、交付和附件的顺序。"),
    "rounds": ("轮次校验", "共享两套顺序校验，保留各自的答题规则，防止空洞数组绕过检查。"),
    "import": ("导入升级", "先让卡组读取第二版格式，再扩展到测验并复用公共解析逻辑。"),
    "merge": ("窗口合并", "先合并顶层配色，再合并同一会话里的偏好，不丢失其他窗口的改动。"),
    "anchors": ("批注定位", "先在唯一匹配时自动重定位，随后改为仅对主动开启的批注生效。"),
    "recall": ("历史去重", "从全局去重改为只折叠相邻重复项，再限制历史长度。"),
    "step": ("交接回滚", "修复排队输入的回滚。写入进程在文件替换后退出，回执丢失。"),
    "notice": ("协议提示", "合并重复的未识别协议消息。写入进程在文件替换前退出。"),
    "docs": ("文稿引用", "在确认文档和图片引用时保留元数据，避免误删未确认的内容。"),
    "quiz": ("字符边界", "截断测验答案时保留完整的 Unicode 码点，同时保持原有长度限制。"),
}
FAMILIES = {
    "defect": "缺陷",
    "refactor": "跨文件",
    "milestone": "分步交付",
    "revision": "需求反转",
    "interruption": "写入中断",
    "boundary": "边界",
}


def diff(a: dict[str, str], b: dict[str, str]) -> str:
    out: list[str] = []
    for key in a:
        if a[key] != b[key]:
            out.extend(
                unified_diff(
                    a[key].splitlines(),
                    b[key].splitlines(),
                    fromfile="a/" + key,
                    tofile="b/" + key,
                    n=2,
                    lineterm="",
                )
            )
    return "\n".join(out)


def actions(stage: Data, review: list[Data]) -> list[Data]:
    calls = {c["at"]: c for c in review if c["stage"] == stage["stage"]}
    raw = {c["at"]: c["reply"] for c in stage["calls"]}
    check(calls.keys() == raw.keys(), "missing action metadata")
    events = stage["events"]
    items = []
    for i in range(len(events) + 1):
        e = events[i] if i < len(events) else None
        c = calls.get(i)
        if not c and not e:
            continue
        item = {
            "op": e["plan"].get("op", "?") if e else c["op"] if c else "none",
            "result": e["status"] if e else stage["error"],
            "kind": c["kind"] if c else "local",
            "cost": c["tokens"] if c else 0,
            "unknown": bool(c and "total_tokens" not in raw[i]),
            "ms": c["ms"] if c else 0,
            "timed": bool(c and "ms" in raw[i]),
            "exact": bool(c and c["exact"]),
        }
        if e:
            if e["details"].get("failed"):
                item["tests"] = list(e["details"]["failed"])
            if e["details"].get("reason"):
                item["why"] = e["details"]["reason"]
            if item["op"] == "read":
                item["start"] = e["plan"].get("start", 1)
        items.append(item)
    return items


def edits(before: dict[str, str], stage: Data, chain: list[Data]) -> None:
    # Keep net diff as the main view. Also show the first, unsuccessful
    # edit when a later write would otherwise erase the diagnostic evidence.
    if sum(e["before"] != e["after"] for e in stage["events"]) < 2:
        return
    files = before
    pending = None
    for n, event in enumerate(stage["events"]):
        check(revision(files) == event["before"], "wrong edit sequence")
        if event["plan"].get("op") in ("apply", "edit") and event["status"] != "rejected":
            pending = event["plan"]
        if event["before"] != event["after"]:
            if not pending:
                raise ValueError("missing edit")
            new = independent_lines(files, pending)
            check(revision(new) == event["after"], "wrong intermediate version")
            chain[n]["edit"] = diff(files, new)
            files, pending = new, None


def compact(row: Data, result: Data, review: Data) -> Data:
    trial = row["trial"]
    check(trial["key"] == result["key"] == review["key"], "wrong review key")
    before = snapshot(trial["name"])
    stages = []
    for s, p, extra, after in zip(
        row["stages"], result["parts"], review["stages"], outputs(row), strict=True
    ):
        chain = actions(s, review["calls"])
        edits(before, s, chain)
        check(sum(a["kind"] != "local" for a in chain) == p["requests"], "unmapped requests")
        check(sum(a["cost"] for a in chain) == p["total_tokens"], "unmapped costs")
        check(sum(a["unknown"] for a in chain) == p["unmetered"], "missing usage mismatch")
        stages.append(
            {
                "actions": chain,
                "error": p["error"],
                "ok": p["pass"],
                "submitted": p["public"],
                "first": p["first"],
                "attempted": p["attempted"],
                "private": list(p["hidden_bad"]),
                "visible": list(p["public_bad"]),
                "legacy": extra["new_failures"],
                "old": extra["previous_rules"],
                "version": extra["version"][:12],
                "diff": diff(before, after),
            }
        )
        before = after
    return {
        **{k: trial[k] for k in ("key", "arm", "inline", "repeat", "name", "block")},
        "ok": result["pass"],
        "submitted": result["public"],
        "first": result["first"],
        "verified": result["verified"],
        "n": result["requests"],
        "tokens": result["total_tokens"],
        "unmetered": result["unmetered"],
        "us": result["elapsed_us"],
        "reason": result["reason"],
        "stages": stages,
    }


def metadata() -> Data:
    check(set(JOBS) == set(FAMILY), "missing ticket labels")
    return {
        name: {
            "title": title,
            "note": note,
            "category": FAMILIES[FAMILY[name]],
            "files": list(snapshot(name)),
            "tests": [[len(t.exposed()), len(t.private)] for t in scopes(name)],
            "requests": [t.request for t in scopes(name)],
        }
        for name, (title, note) in JOBS.items()
    }


def dataset() -> Data:
    contract = locked()
    report = json.loads(SUMMARY.read_bytes())
    more = json.loads(RESULT.read_bytes())
    diagnostics = json.loads(DEST.read_bytes())
    edge_results = json.loads(EDGES.read_bytes())
    check(
        text_hash(RECEIPTS) == report["receipts"]
        and text_hash(SEAL) == report["seal"]
        and text_hash(SUMMARY)
        == more["summary"]
        == diagnostics["comparison"]
        == edge_results["summary"]
        and text_hash(RESULT) == diagnostics["supplement"] == edge_results["legacy"],
        "different artifacts",
    )
    allrows = [
        compact(r, p, m)
        for r, p, m in zip(records(), report["trials"], more["review"], strict=True)
    ]
    check(len(allrows) == len(contract["trials"]), "incomplete data")
    slots = {(r["key"], r["stage"]): r for r in edge_results["rows"]}
    check(len(slots) == len(edge_results["rows"]), "duplicate boundary check")
    for r in allrows:
        if r["name"] not in ("queue", "rounds", "merge"):
            continue
        for i in range(len(scopes(r["name"]))):
            test = slots.pop((r["key"], i))
            check((i < len(r["stages"])) == test["reached"], "different reached node")
            if not test["reached"]:
                continue
            s = r["stages"][i]
            check(s["submitted"] == test["submitted"], "different eligibility")
            if test["submitted"]:
                check(test["version"][:12] == s["version"], "different edge copy")
                s["edges"] = [k for k, v in test["checks"].items() if v != "pass"]
                control = test.get("restore", {})
                if control.get("status") == "restored":
                    s["restored"] = not (
                        control["legacy_bad"]
                        or control["formal_bad"]
                        or any(v != "pass" for v in control["checks"].values())
                    )
    check(not slots, "unused boundary checks")
    for arm in ARMS:
        for scope in ("primary", "directory", "preloaded", "repeat", "all"):
            group = [
                r
                for r in allrows
                if r["arm"] == arm
                and (
                    scope == "all"
                    or (scope == "repeat" and r["repeat"])
                    or (
                        not r["repeat"]
                        and (
                            scope == "primary"
                            or scope == "preloaded"
                            and r["inline"]
                            or scope == "directory"
                            and not r["inline"]
                        )
                    )
                )
            ]
            if not group:
                continue
            main = report[scope]["arms"][arm]
            for k, column in (
                ("pass", "ok"),
                ("public", "submitted"),
                ("total_tokens", "tokens"),
                ("unmetered", "unmetered"),
                ("requests", "n"),
                ("elapsed_us", "us"),
            ):
                check(main[k] == sum(r[column] for r in group), "display total drift")
    return {
        "jobs": metadata(),
        "arms": ARMS,
        "rows": allrows,
        "model": contract["connection"]["model"],
        "matches": diagnostics["matches"],
        "versions": {k: r["version"] for k, r in contract["clients"].items()},
        "seal": report["seal"][:12],
        "receipts": report["receipts"][:12],
    }


def render(data: Data) -> str:
    def read(name: str) -> str:
        return (HERE / name).read_text("utf8")

    compact_data = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    for c in ("<", ">", "&", "\u2028", "\u2029"):
        compact_data = compact_data.replace(c, f"\\u{ord(c):04x}")
    script = read("explorer.js")
    token = base64.b64encode(sha256(script.encode()).digest()).decode("ascii")
    page = read("template.html")
    for key, value in [
        ("SCRIPT_HASH", token),
        ("STYLE", read("page.css")),
        ("CODE", script),
        ("DATA", compact_data),
    ]:
        check(page.count("{{" + key + "}}") == 1, "template token")
        page = page.replace("{{" + key + "}}", value)
    return page
