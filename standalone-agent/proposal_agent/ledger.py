"""Write a request before calling the provider. Missing responses never imply free retries."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from copy_agent.files import (
    Data,
    contained,
    directory,
    put_record,
    record,
    require,
    safe_name,
    stamp,
    write_new,
)
from decision_agent import cognix


class Pause(Exception):
    """The owner can resume completed receipts or stop at an unresolved boundary."""


def create(location: Path, manifest: Data) -> Path:
    safe_name(location.name)
    folder = directory(location.parent) / location.name
    require(not folder.exists(), "请指定全新的实验目录")
    folder.mkdir()
    for name in ("scratch", "requests", "answers", "evidence", "copies"):
        (folder / name).mkdir()
    write_new(folder / ".owner", b"1")
    put_record(folder, folder / "manifest.json", manifest)
    return folder


def save(root: Path, where: Path, data: Data) -> None:
    if contained(root, where).exists():
        require(record(root, where) == data, "同一记录与原值不一致，已停止")
    else:
        put_record(root, where, data)


def numeric(value: Any, depth: int = 0) -> bool:
    if depth > 6:
        return False
    if type(value) is list:
        return len(value) <= 64 and all(numeric(v, depth + 1) for v in value)
    return type(value) is int and -999 <= value <= 999


def answer_ok(kind: str, value: Any) -> bool:
    if type(value) is not list:
        return False
    if kind == "analogy":
        return len(value) == 2 and all(
            type(x) is str and re.fullmatch("[一-鿿，。！？、：]{1,88}", x) for x in value
        )
    return numeric(value)


class Ledger:
    """Recompute decisions on resume. Reuse an answer only for the identical question."""

    def __init__(
        self,
        root: Path,
        manifest: Data,
        *,
        live: bool = False,
        allowance: int = 0,
        replay: Data | None = None,
    ):
        require(not (live and replay is not None), "回放与实际请求不能混用")
        require(type(allowance) is int and 0 <= allowance <= 64, "请求上限应为 0 至 64")
        self.root = root
        self.manifest = manifest
        self.scope = stamp(manifest)
        self.live = live
        self.allowance = allowance
        self.replay = replay
        self.calls: list[Data] = []
        self.tokens = 0
        self.sends = 0
        self.binding: Data | None = None
        if replay is not None:
            require(replay["scope"] == self.scope and replay["manifest"] == manifest, "回放材料与任务不符")
            require(
                type(replay["calls"]) is list and len(replay["calls"]) <= manifest["limit"],
                "回放次数越界",
            )

    def note(self, name: str, **facts: Any) -> None:
        safe_name(name)
        save(self.root, self.root / "evidence" / (name + ".json"), {"scope": self.scope, **facts})

    def _binding(self) -> Data:
        if self.binding is not None:
            return self.binding
        where = self.root / "binding.json"
        if where.exists():
            binding = record(self.root, where)
        elif self.replay is not None:
            binding = {"mode": "replay", "tape": stamp(self.replay)}
            save(self.root, where, binding)
        elif self.live and self.allowance:
            route = cognix.study_connection()
            if "error" == route.get("status"):
                raise Pause("desktop-" + route["code"])
            binding = {"mode": "desktop", **route}
            save(self.root, where, binding)
        else:
            raise Pause("request_limit")
        if self.replay is not None:
            require(binding == {"mode": "replay", "tape": stamp(self.replay)}, "不能更换回放或覆盖真实调用")
        else:
            require(binding["mode"] == "desktop", "本目录只允许使用原回放")
        self.binding = binding
        return binding

    def ask(self, label: str, kind: str, data: Data) -> list[Any]:
        i = len(self.calls)
        require(i < self.manifest["limit"], "提案次数超出本次授权")
        require(all(numeric(v) for v in data.values()), "问题只能含有合成数字数据")
        binding = self._binding()
        name = f"{i+1:03d}.json"
        sent = self.root / "requests" / name
        back = self.root / "answers" / name
        task = {"kind": kind, "data": data}
        key = {"label": label, "kind": kind, "question": stamp(task)}
        request = {
            **key,
            "task": task,
            "scope": self.scope,
            "binding": stamp(binding),
            "sequence": i + 1,
        }
        if contained(self.root, sent).exists():
            require(record(self.root, sent) == request, "请求的任务、次序或依据已改变")
            if not contained(self.root, back).exists():
                raise Pause("unresolved_request")
            receipt = record(self.root, back)
        else:
            require(not contained(self.root, back).exists(), "存在没有请求的回答")
            if self.replay is not None:
                calls = self.replay["calls"]
                require(
                    i < len(calls) and all(calls[i][k] == v for k, v in key.items()), "回放问题或次序不一致"
                )
                save(self.root, sent, request)
                result = calls[i]["result"]
            else:
                if not self.live or self.sends >= self.allowance:
                    raise Pause("request_limit")
                save(self.root, sent, request)
                self.sends += 1
                result = cognix.study_proposal(binding["route"], kind, data)
                if result.get("status") == "error":
                    result = {
                        "error": result["code"],
                        **{k: result[k] for k in ("format", "tokens") if k in result},
                    }
                else:
                    require(
                        all(result.get(k) == binding[k] for k in ("provider", "model", "protocol")),
                        "模型连接不符",
                    )
            receipt = {"request": stamp(request), "result": result}
            save(self.root, back, receipt)
        require(receipt["request"] == stamp(request), "回执归属错误")
        item = receipt["result"]
        if "error" in item:
            # A terminal format refusal can inform a different representation
            # within the same proposal allowance. A timeout cannot.
            if item["error"] in ("reply", "limit", "incomplete"):
                require(set(item) <= {"error", "format", "tokens"}, "异常的拒绝记录")
                if "format" in item:
                    require(
                        item["error"] == "reply"
                        and type(item["format"]) is int
                        and 1 <= item["format"] <= 4,
                        "未知的拒绝类型",
                    )
                recorded = item.get("tokens", 0)
                require(type(recorded) is int and 0 <= recorded <= 10**8, "用量无效")
                self.tokens += recorded
                self.calls.append({**key, "result": item})
                return []
            raise Pause("provider_failure")
        require(answer_ok(kind, item["proposal"]), "不可核验的提案")
        require(
            all(
                type(item[k]) is str and re.fullmatch("[a-zA-Z0-9_.:@+/-]{1,256}", item[k])
                for k in ("provider", "model", "protocol")
            ),
            "提案来源无效",
        )
        tokens = item.get("tokens", 0)
        require(type(tokens) is int and 0 <= tokens <= 10**8, "用量无效")
        self.tokens += tokens
        self.calls.append({**key, "result": item})
        return list(item["proposal"])

    def tape(self) -> Data:
        if self.replay is not None:
            require(len(self.calls) == len(self.replay["calls"]), "回放仍有未核对的回答")
        return {"manifest": self.manifest, "scope": self.scope, "calls": self.calls}
