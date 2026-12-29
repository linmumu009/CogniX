"""Turn an empirical loss of distinction into a controlled, answerable question."""

from __future__ import annotations

from itertools import combinations

from decision_agent.model import names

from .records import Data, check, project, review


def contrast(task: Data, readings: dict[str, int], left: int) -> Data:
    """Keep the historical diagnosis fixed. New interventions are not training rows."""
    raw = {k: v for k, v in task.items() if k not in ("budget", "vary")}
    report = review(raw)
    vary = names(task["vary"], "vary")
    check(vary <= set(raw["fields"]), "未声明的可变字段")
    if not report.get("gaps", {}).get("representation"):
        return report
    if len(raw["actions"]) != 2 or not all(len(r["ok"]) == 1 for r in raw["records"]):
        return {**report, "status": "unknown", "reason": "nonbinary_verdict"}

    # A contrast must leave both the current view and every fixed condition intact.
    fixed = tuple(
        i for i, field in enumerate(raw["fields"]) if field in raw["focus"] or field not in vary
    )
    cases = {x: y for x, y in readings.items()}
    for r in raw["records"]:
        value = raw["actions"].index(r["ok"][0])
        if cases.setdefault(r["x"], value) != value:
            return {
                **report,
                "status": "conflict",
                "reason": "unstable_reading",
                "research": {"input": r["x"], "text": "同一输入的验收结果不稳定。还缺哪项观察？"},
            }

    # A single column fitting yesterday's rows may already fail on a new pair.
    # Retire that conjecture without rewriting the historical error counts.
    proposal = next(q for q in report["questions"] if q["kind"] == "representation")
    indices = tuple(raw["fields"].index(f) for f in raw["focus"] + proposal["add"])
    examples: dict[str, str] = {}
    for x, outcome in cases.items():
        other = examples.setdefault(project(x, indices), x)
        if cases[other] != outcome:
            report["withdrawn"] = {
                "add": proposal["add"],
                "pair": [x, other],
                "results": [outcome, cases[other]],
            }
            report["questions"].remove(proposal)
            break

    def closest(data: dict[str, int]) -> tuple[int, str, str] | None:
        by_context: dict[str, list[str]] = {}
        for x in sorted(data):
            by_context.setdefault(project(x, fixed), []).append(x)
        return min(
            (
                (sum(p != q for p, q in zip(a, b)), a, b)
                for group in by_context.values()
                for a, b in combinations(group, 2)
                if data[a] != data[b]
            ),
            default=None,
        )

    pair = closest(cases)
    if pair is None:
        return {
            **report,
            "status": "blocked",
            "minimum": None,
            "research": {"text": "没有同一获准环境下的相反结果。需要什么额外对照材料？"},
        }
    distance, a, b = pair
    diff = [i for i in range(len(a)) if a[i] != b[i]]
    current = {
        "pair": [a, b],
        "results": [cases[a], cases[b]],
        "labels": raw["actions"],
        "different": [raw["fields"][i] for i in diff],
    }
    price = (distance - 1).bit_length()
    if distance == 1:
        return {
            **report,
            "status": "localized",
            "minimum": 0,
            "contrast": current,
            "research": {"text": f"这对输入只在「{current['different'][0]}」上有差异。换个环境还成立吗？"},
        }
    # Mixing half of a nearest opposite pair cannot revisit an old point:
    # either old answer would have yielded a strictly shorter contrast.
    cut = diff[distance // 2]
    x = b[:cut] + a[cut:]
    assert x not in cases
    forecasts = {}
    for y in (0, 1):
        child = closest({**cases, x: y})
        assert child is not None
        d, u, v = child
        forecasts[str(y)] = {"pair": [u, v], "distance": d, "remaining_cost": (d - 1).bit_length()}
    q = {
        **current,
        "input": x,
        "cost": 1,
        "branches": forecasts,
        "text": f"视图相同而验收相反。将 {x} 交给原验收，哪一组差别还能改变结果？",
    }
    if price > left:
        return {
            **report,
            "status": "over_budget",
            "minimum": price,
            "short": price - left,
            "research": q,
        }
    return {**report, "status": "ask", "minimum": price, "question": q}
