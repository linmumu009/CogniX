"""Retrospective question generation on the *same* 16 archived copy decisions."""

from __future__ import annotations

import json
from itertools import combinations
from pathlib import Path

from inquiry import inquire

from .oracle import Data, require

JOURNAL = Path(__file__).resolve().parents[1] / "field" / "recovery.jsonl"


def archived(arm: str) -> Data:
    rows = [json.loads(line) for line in JOURNAL.read_text(encoding="utf8").splitlines()]
    actions = sorted({r["want"] for r in rows} | {r[arm] for r in rows})
    public = ["原建议1", "原建议2", "原建议3", "原建议4", "允许查单"]
    other = ["只看差异", "要求停止", "有未决操作", "计数依据失效", "逐页依据失效"]
    task: Data = {
        "task": "review",
        "scope": "恢复记录",
        "actions": actions,
        "focus": public,
        "fields": public + other,
        "policy": {},
        "records": [],
    }
    for r in rows:
        key = format(actions.index(r[arm]), "04b") + str(int(r["query"]))
        task["policy"][key] = r[arm]
        # Collapse sent/effect into the one visible pending flag. No hidden effect bit.
        values = [
            r["mode"] == "diff",
            r["mode"] == "stop",
            bool(r["phase"]),
            r["expiry"] in ("count", "shared"),
            r["expiry"] in ("verify", "shared"),
        ]
        task["records"].append(
            {
                "id": f"R{r['case']}",
                "x": key + "".join(str(int(v)) for v in values),
                "ok": [r["want"]],
            }
        )
    return task


def verify_transfer() -> Data:
    results = {}
    for arm, misses in (("priority", 0), ("no_pending", 7), ("no_expiry", 4)):
        task = archived(arm)
        out = inquire(task)
        require(out["errors"][0] == misses, "historical error count")
        rows = task["records"]
        extra: list[str] = next(
            (q["add"] for q in out["questions"] if q["kind"] == "representation"), []
        )
        focus = len(task["focus"])

        def distinguishes(names: tuple[str, ...] | list[str]) -> bool:
            positions = [*range(focus), *(task["fields"].index(c) for c in names)]
            return all(
                a["ok"] == b["ok"] or any(a["x"][i] != b["x"][i] for i in positions)
                for a, b in combinations(rows, 2)
            )

        require(distinguishes(extra), "retained ambiguity")
        for size in range(len(extra)):
            require(
                not any(distinguishes(cols) for cols in combinations(task["fields"][focus:], size)),
                "a smaller view suffices",
            )
        results[arm] = out
    return results
