from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from decision_agent import Problem, Session

BASE = Path(__file__).resolve().parents[1]
Data = dict[str, Any]


def example(case: str = "packing") -> Data:
    data: Data = json.loads((BASE / "examples" / f"{case}.json").read_text(encoding="utf-8"))
    return data


def task(*actions: Data, budget: int = 4) -> Data:
    return {
        "scope": "sample@1",
        "budget": budget,
        "cases": ["a", "b"],
        "goals": [{"id": "ready", "evidence": [["x"]]}],
        "trusted": ["s"],
        "permissions": ["r", "w"],
        "actions": list(actions),
    }


def action(key: str, cost: int = 1, **options: Any) -> Data:
    return {
        "id": key,
        "kind": "observe",
        "cost": cost,
        "permissions": ["r"],
        "sources": ["s"],
        "outcomes": [{"label": "ok", "add": ["x"]}],
        **options,
    }


def session(data: Data | None = None) -> Session:
    return Session(Problem.read(example() if data is None else data))


def step(agent: Session, key: str, label: str, expected: str | None = None) -> None:
    agent.begin(key, expected)
    agent.receive(key, agent.problem.scope, label)


def both(cost: int) -> Data:
    return action(
        "同时查",
        cost,
        permissions=["读取"],
        sources=["构建记录"],
        requires=["旧清单可用"],
        outcomes=[
            {"label": bits, "cases": [case]}
            for bits, case in zip(["00", "10", "11"], ["采集", "合并", "装包"], strict=True)
        ],
    )
