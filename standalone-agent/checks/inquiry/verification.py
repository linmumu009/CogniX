"""Offline validation. All fixed questions have an independent, finite reference."""

from __future__ import annotations

from collections import Counter
from copy import deepcopy
import json
from pathlib import Path
from typing import Any

from inquiry import inquire, replay

from .assess import probe_trial, screen_trial
from .blindspots import blind_spots
from .cases import erasures, handoffs, histories, probes, switches
from .contrast import verify_contrasts
from .oracle import require, verify_memory, verify_review
from .transfer import verify_transfer

Data = dict[str, Any]
ROOT = Path(__file__).resolve().parents[2]


def controls() -> Data:
    sample = json.loads((ROOT / "examples/inquiry/columns.json").read_text(encoding="utf8"))
    before = inquire(sample)
    require(before.pop("history") == [], "new task with old replies")
    require(before["question"]["input"] == "001" and before["minimum"] == 1, "missed key input")
    for bit in (0, 1):
        out = inquire(sample, [bit])
        require(
            out["answer"]["001"] == bit and out["answer"]["110"] == 0 and out["spent"] == 1,
            "wrong response",
        )
        require(out["single"] == bit, "did not keep or retract old rule")
        require(out["history"][0]["before"] == before, "future answer influenced action")
    decisions = []
    changes: list[tuple[Data, str]] = [
        ({"targets": ["110"], "budget": 0}, "settled"),
        ({"blocked": ["001"]}, "blocked"),
        ({"prices": {"001": 2}}, "over_budget"),
        ({"seen": {**sample["seen"], "110": 1}}, "conflict"),
        ({"premise": "open"}, "over_budget"),
        ({"premise": "open", "targets": ["110"]}, "ask"),
        ({"fields": list("abcdef"), "seen": {}}, "unknown"),
    ]
    for change, want in changes:
        task = {**sample, **change}
        out = inquire(task)
        require(out["status"] == want and out["spent"] == 0, "negative control")
        require(("question" in out) == (want == "ask"), "bad request")
        decisions.append(want)
    ticket = {"ticket": before["question"]["ticket"], "value": 1}
    for card, receipts in [
        (sample, [ticket, ticket]),
        (dict(sample, scope="other"), [ticket]),
        (dict(sample, prices={"001": 2}), [ticket]),
    ]:
        try:
            replay(card, receipts)
        except ValueError:
            pass
        else:
            raise AssertionError("stale or repeated receipt")
    return {"directions": decisions, "rejected_receipts": 3, "split": before["question"]}


def hidden_triple() -> Data:
    # No promise about the number of variables. A real read is required to
    # reject a plausible constant model. It fails only on the 001 trigger.
    card = {
        "task": "screen",
        "scope": "hidden-triple",
        "size": 10_000,
        "seen": {},
        "premise": "open",
        "budget": 30,
    }
    out = inquire(card, [0] * 30)
    require(out["status"] == "unknown" and "answer" not in out, "overclaim")
    for e in out["history"]:
        require(e["before"]["question"]["input"][:3] != "001", "invalid control")
    longer = dict(card, budget=31)
    more = inquire(longer, [0] * 30)
    check = more["question"]
    require(check["stage"] == "challenge" and check["prediction"] == 0, "no targeted doubt")
    response = int(check["input"][:3] == "001")
    after = inquire(longer, [0] * 30 + [response])
    require(
        response == 1 and after["status"] == "conflict" and "answer" not in after,
        "did not withdraw",
    )
    require(after["history"][-1]["before"]["question"] == check, "not a prereading forecast")
    return {
        "before": out["status"],
        "after": after["status"],
        "prediction": check["prediction"],
        "observed": response,
        "first_three": check["input"][:3],
        "spent": after["spent"],
    }


def fixed() -> Data:
    review: Counter[str] = Counter()
    tags: Counter[str] = Counter()
    for task in histories():
        out = inquire(task)
        verify_review(task, out)
        review[out["status"]] += 1
    for task in handoffs():
        out = inquire(task)
        verify_memory(task, out)
        tags[out["status"]] += 1
    require(sum(review.values()) == 1536 and sum(tags.values()) == 2401, "missing cases")
    return {
        "review": dict(review),
        "retention": dict(tags),
        "contrast": verify_contrasts(),
        "transfer": verify_transfer(),
        "controls": controls(),
        "triple": hidden_triple(),
        "blind_spots": blind_spots(),
    }


def batch(seed: int) -> tuple[Data, list[Data]]:
    rows = []
    for task in erasures(seed):
        out = inquire(task)
        verify_memory(task, out)
        rows.append(
            {
                "task": "retain",
                "fields": len(task["fields"]),
                "lost": task["lost"],
                "status": out["status"],
                "contexts": out["contexts"],
                "conflicts": len(out["conflicts"]),
            }
        )
    for kind, card, truths in probes(seed):
        old = deepcopy(card)
        report = probe_trial(kind, card, truths)
        require(card == old, "changed original card")
        rows.append(report)
    for trial in switches(seed):
        rows.append(screen_trial(*trial))

    probes_only = [r for r in rows if "traces" in r]
    screens = [r for r in rows if r["task"] == "screen"]
    require(
        Counter(r["task"] for r in rows)
        == {
            "paired": 32,
            "identify": 32,
            "restrictions": 32,
            "target": 32,
            "retain": 10,
            "screen": 16,
        },
        "bad mix",
    )
    require(len({r["truth"] for r in screens}) == 16, "incomplete truth tables")
    require(len({r["public"]["scope"] for r in probes_only}) == 64, "duplicated parent task")
    confirmed = [r for r in probes_only if r["status"] in ("ask", "settled")]
    for r in confirmed:
        require(r["minimum"] <= r["greedy"], "baseline beats alleged optimum")
    summary = {
        "memory": dict(Counter(r["status"] for r in rows if r["task"] == "retain")),
        "decisions": dict(Counter(r["status"] for r in probes_only)),
        "by_family": {
            k: dict(Counter(r["status"] for r in probes_only if r["task"] == k))
            for k in ("paired", "identify", "restrictions", "target")
        },
        "audited_nodes": sum(r["tree_nodes"] for r in probes_only),
        "paired_cards": sum(r["task"] == "paired" for r in rows),
        "actual": {
            "old": dict(Counter(x["result"] for r in probes_only for x in r["old"])),
            "old_spent": sum(x["spent"] for r in probes_only for x in r["old"]),
            "agent": dict(Counter(result for r in probes_only for result in r["outcomes"])),
            "agent_spent": sum(x[2] for r in probes_only for path in r["traces"] for x in path),
        },
        "optimum_vs_greedy": {
            "feasible": len(confirmed),
            "cheaper": sum(r["minimum"] < r["greedy"] for r in confirmed),
            "greedy_outside_budget": sum(r["greedy"] > r["public"]["budget"] for r in confirmed),
            "minimum_sum": sum(r["minimum"] for r in confirmed),
            "greedy_sum": sum(r["greedy"] for r in confirmed),
        },
        "screen": {
            "count": len(screens),
            "min": min(r["reads"] for r in screens),
            "max": max(r["reads"] for r in screens),
            "total": sum(r["reads"] for r in screens),
            "single_flip_misses_some": sum(r["isolated_missed"] > 0 for r in screens),
        },
    }
    return summary, rows
