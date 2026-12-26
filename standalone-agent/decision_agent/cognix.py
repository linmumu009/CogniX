"""Optional CogniX proposal. The local planner alone decides and spends."""

from __future__ import annotations

import json
import os
import platform
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

from .model import Names, Problem, State

AGENT = Path(__file__).resolve().parents[1]
ROOT = AGENT.parent
Data = dict[str, Any]

ERRORS = {
    "runtime": "找不到 CogniX 开发运行时或连接模块，请先准备桌面端开发环境。",
    "profile": "无法读取 CogniX 已保存的连接，确认桌面端已配置 API 供应商。",
    "selection": "未找到所选 API 连接。请在桌面端选定，或指定 --connection 供应商ID 模型ID。",
    "disabled": "所选模型不存在、已停用或与连接协议不兼容。",
    "key": "该连接没有已保存的密钥，请在桌面端检查。",
    "stale": "连接已变更，请在桌面端重新选定后再试。",
    "unlock": "无法通过桌面端解锁所选连接，请检查当前系统账号和模型设置。",
    "protocol": "暂不支持所选协议。",
    "network": "无法连接模型服务，请检查网络和已保存的地址。",
    "timeout": "请求超时，可能已经计费，未自动重试。",
    "input": "任务超过模型提案的输入上限。",
    "reply": "没有收到可核验的动作编号，已忽略该回复。",
    "incomplete": "模型回复未完整生成，未采用。",
    "limit": "模型生成达到本次输出上限，未采用未完成的回复。",
    "bridge": "桌面连接进程未正常返回，未自动重试。",
}


def _runtime() -> Path:
    if sys.platform not in ("win32", "darwin"):
        raise OSError("Unsupported desktop")
    windows = sys.platform == "win32"
    build = ROOT / "build"
    script = ROOT / "scripts" / ("windows.mjs" if windows else "macos.mjs")
    version = re.search(
        r"const electron(?:Version)?\s*=\s*'(\d+\.\d+\.\d+)'", script.read_text(encoding="utf-8")
    )
    if not version or not (build / "shared" / "model-capabilities.js").is_file():
        raise OSError("Missing desktop build")
    folder = "electron-" + version[1]
    if windows:
        return build / folder / "electron.exe"
    arch = "arm64" if platform.machine() == "arm64" else "x64"
    return build / f"{folder}-darwin-{arch}" / "Electron.app/Contents/MacOS/Electron"


def _snapshot(problem: Problem, state: State, available: int) -> tuple[Data, list[str]]:
    """Use dense indices. No file paths, messages, names, receipt text or solved policy."""
    cases = sorted(state.cases)
    facts: dict[str, int] = {}

    def tokens(values: Names) -> list[int]:
        return [facts.setdefault(value, len(facts)) for value in sorted(values)]

    def worlds(group: Names) -> list[int]:
        return [i for i, case in enumerate(cases) if case in group]

    goals = []
    for goal in problem.goals:
        own = {case: i for i, (_, group) in enumerate(goal.answers) for case in group}
        goals.append(
            {
                "answers": [own[c] for c in cases] if own else [],
                "any": [tokens(group) for group in goal.evidence],
                "against": [tokens(group) for group in goal.against],
            }
        )
    names = []
    actions = []
    for a in problem.actions:
        if not a.permissions <= problem.permissions or not a.sources <= problem.trusted:
            continue
        names.append(a.id)
        actions.append(
            {
                "id": len(names),
                "cost": a.cost,
                "requires": tokens(a.requires),
                "unless": tokens(a.unless),
                "needs_if": [
                    [facts.setdefault(f, len(facts)), worlds(group)]
                    for f, group in a.needs_if
                    if state.cases & group
                ],
                "outcomes": [
                    {"cases": worlds(o.cases), "remove": tokens(o.remove), "add": tokens(o.add)}
                    for o in a.outcomes
                    if state.cases & o.cases
                ],
            }
        )
    return {
        "budget": available,
        "cases": list(range(len(cases))),
        "facts": tokens(state.facts),
        "goals": goals,
        "actions": actions,
    }, names


def _failure(code: str) -> Data:
    if re.fullmatch("http-[1-5][0-9]{2}", code):
        message = f"模型服务返回 HTTP {code[5:]}，未自动切换连接或重试。"
    else:
        code = code if code in ERRORS else "bridge"
        message = ERRORS[code]
    return {"status": "error", "code": code, "message": message}


def _exchange(
    connection: list[str] | None,
    task: Data | None = None,
    *,
    study: bool = False,
    route: str | None = None,
) -> Data:
    request: Data = {"mode": "info" if task is None else "propose"}
    if study:
        request["mode"] = "study-info" if task is None else "study"
        if task is not None:
            request["route"] = route
    if connection:
        request["connection"] = {"providerId": connection[0], "model": connection[1]}
    if task is not None:
        request["task"] = task
    payload = json.dumps(request, separators=(",", ":"))
    if len(payload) > 16384:
        return _failure("input")
    allowed = {
        "APPDATA",
        "LOCALAPPDATA",
        "USERPROFILE",
        "SYSTEMROOT",
        "WINDIR",
        "SYSTEMDRIVE",
        "TEMP",
        "TMP",
        "TMPDIR",
        "HOME",
        "USER",
        "USERNAME",
        "LANG",
        "PATH",
    }
    env = {k: v for k, v in os.environ.items() if k.upper() in allowed}
    env["COGNIX_DECISION_REQUEST"] = payload
    bridge = AGENT / "cognix" / "desktop.cjs"
    try:
        exe = _runtime()
        if not exe.is_file() or not bridge.is_file():
            return _failure("runtime")
        response = subprocess.run(
            [str(exe), str(bridge)],
            cwd=bridge.parent,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            timeout=55,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return _failure("timeout")
    except OSError:
        return _failure("runtime")

    prefix = b"COGNIX_RESULT "
    lines = [s[len(prefix) :] for s in response.stdout.splitlines() if s.startswith(prefix)]
    if response.returncode or len(lines) != 1 or len(lines[0]) > (8192 if study else 2048):
        return _failure("bridge")
    try:
        reply = json.loads(lines[0])
    except (ValueError, RecursionError):
        return _failure("bridge")
    if not isinstance(reply, dict):
        return _failure("bridge")
    if isinstance(reply.get("error"), str):
        failure = _failure(reply["error"])
        code = reply.get("format")
        if study and reply["error"] == "reply" and type(code) is int and 1 <= code <= 4:
            failure["format"] = code
            if type(reply.get("tokens")) is int and reply["tokens"] >= 0:
                failure["tokens"] = reply["tokens"]
        return failure
    # Return only known fields. Recheck the domain of any proposal in its own verifier.
    if not all(
        isinstance(reply.get(k), str) and re.fullmatch(r"[a-zA-Z0-9_.:@+/-]{1,256}", reply[k])
        for k in ("provider", "model", "protocol")
    ):
        return _failure("bridge")
    info = {k: reply[k] for k in ("provider", "model", "protocol")}
    if study:
        if task is None:
            value = reply.get("route")
            if not isinstance(value, str) or not re.fullmatch("[0-9a-f]{64}", value):
                return _failure("bridge")
            return {**info, "route": value}
        if not isinstance(reply.get("proposal"), list):
            return _failure("reply")
        if type(reply.get("tokens")) is int and reply["tokens"] >= 0:
            info["tokens"] = reply["tokens"]
        return {**info, "proposal": reply["proposal"]}
    if task is None:
        return {"status": "configured", **info}
    index = reply.get("index")
    if type(index) is not int or not 0 <= index <= len(task["actions"]):
        return _failure("reply")
    if type(reply.get("tokens")) is int and reply["tokens"] >= 0:
        info["tokens"] = reply["tokens"]
    return {**info, "index": index}


def study_connection() -> Data:
    """Identify the current desktop deployment. No model request."""
    return _exchange(None, study=True)


def study_proposal(route: str, kind: str, data: Data) -> Data:
    """Send one bounded, synthetic question with the pinned desktop selection."""
    return _exchange(None, {"kind": kind, "data": data}, study=True, route=route)


def inspect_connection(connection: list[str] | None) -> Data:
    return _exchange(connection)


def propose(problem: Problem, state: State, decision: Data, connection: list[str] | None) -> Data:
    """Ask at most once. The reply cannot become a receipt, dispatch or command."""
    if decision["status"] not in {"act", "over_budget", "no_strategy"}:
        return {"status": "skipped", "reason": decision["status"]}
    task, names = _snapshot(problem, state, decision["budget"]["available"])
    if not names:
        return {"status": "skipped", "reason": "no_candidates"}
    response = _exchange(connection, task)
    if response.get("status") == "error":
        return response
    index = response.pop("index")
    if index == 0:
        return {**response, "status": "abstained", "choice": None}
    action = names[index - 1]
    option = decision["options"][action]
    if action == decision["choice"]:
        status = "agrees"
    elif option["status"] == "feasible":
        status = "alternative"
    else:
        status = "rejected"
    return {**response, "status": status, "choice": action, "assessment": option["status"]}


def describe_connection(info: Data) -> str:
    if info["status"] == "error":
        return f"CogniX 模型请求未完成。{info['message']}"
    if info["status"] == "skipped":
        return f"当前无需模型提案，未发出请求（{info['reason']}）。"
    label = {
        "configured": "已选中，未请求模型",
        "agrees": "建议与本地选择一致",
        "alternative": "建议可行，保留本地优先选择",
        "rejected": "建议未通过本地核验",
        "abstained": "模型未推荐行动",
    }[info["status"]]
    prefix = f"CogniX  {info['provider']} / {info['model']} / {info['protocol']}"
    choice = f"  提议 {info['choice']}" if info.get("choice") else ""
    usage = f"  {info['tokens']} tokens" if "tokens" in info else ""
    return f"{prefix}{choice}  {label}{usage}"
