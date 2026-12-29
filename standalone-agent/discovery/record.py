"""Stable serialization and bounded proposal records, shared by online use and replay."""

from __future__ import annotations

from hashlib import sha256
import json
import os
from pathlib import Path
import re
from typing import Any

from decision_agent.model import fields, parse_json
from inquiry.records import check
from .features import Data


def encode(value: Any) -> str:
    return json.dumps(
        value, sort_keys=True, ensure_ascii=True, separators=(",", ":"), allow_nan=False
    )


def digest(value: Any) -> str:
    return sha256(encode(value).encode()).hexdigest()


def save(path: Path, data: Any) -> None:
    with path.open("xb") as out:
        out.write((encode(data) + "\n").encode())
        out.flush()
        os.fsync(out.fileno())


def load(path: Path) -> Any:
    return parse_json(path.read_text("utf-8-sig"))


def packet(rows: Any) -> list[list[Any]]:
    check(isinstance(rows, list) and 1 <= len(rows) <= 160, "invalid proposal observations")
    for r in rows:
        check(
            isinstance(r, list)
            and len(r) == 2
            and isinstance(r[0], str)
            and re.fullmatch("[01]{1,32}", r[0]) is not None
            and type(r[1]) is int
            and r[1] in (0, 1),
            "only anonymous binary records permitted",
        )
    check(len({x for x, y in rows}) == len(rows), "duplicate proposal observations")
    return rows


def reply(data: Data) -> Data:
    fields(data, "model reply", "", "proposals error input_tokens output_tokens ms")
    for k in ("ms", "input_tokens", "output_tokens"):
        if k in data:
            check(type(data[k]) is int and 0 <= data[k] < 10**9, "invalid metering")
    check(("error" in data) != ("proposals" in data), "ambiguous provider status")
    if "error" in data:
        check(
            isinstance(data["error"], str)
            and re.fullmatch(
                "http-[1-5][0-9]{2}|bridge|stale|input|timeout|transport|protocol|format|incomplete|size|unresolved",
                data["error"],
            )
            is not None,
            "unsafe error text",
        )
    else:

        def limited(x: Any, level: int) -> bool:
            if level > 8:
                return False
            if isinstance(x, list):
                return len(x) <= 3 and all(limited(v, level + 1) for v in x)
            if type(x) is int:
                return 1 <= abs(x) <= 32
            return (
                isinstance(x, str)
                and re.fullmatch("[ij][1-8]|and|or|xor|not|all|any|odd", x) is not None
            )

        a = data["proposals"]
        check(
            isinstance(a, list)
            and len(a) <= 8
            and all(limited(x, 0) for x in a)
            and len(encode(a)) <= 4096,
            "unsafe proposal",
        )
    return data
