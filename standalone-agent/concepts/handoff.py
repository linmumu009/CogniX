"""Turn stage-five handoff distinctions into a program, then check its entire scope."""

from __future__ import annotations

from collections import deque
from typing import Iterable

from inquiry import inquire
from inquiry.records import check

from .machines import Data, Machine, compatible, programs, question, smallest


def certify(machine: Machine) -> Data:
    """Reach all pairs of runs with exactly one differing symbol, at any length."""
    todo = deque([(0, 0, False, "", "")])
    seen = {(0, 0, False)}
    while todo:
        i, j, changed, left, right = todo.popleft()
        if changed and machine.output[i] == machine.output[j]:
            return {"all_widths": False, "pair": [left, right], "value": machine.output[i]}
        for a, b in ((0, 0), (1, 1), (0, 1), (1, 0)):
            if changed and a != b:
                continue
            state = (machine.step[i][a], machine.step[j][b], changed or a != b)
            if state not in seen:
                seen.add(state)
                todo.append((*state, left + str(a), right + str(b)))
    return {"all_widths": True, "reachable": len(seen)}


def derive(tasks: Iterable[Data]) -> Data:
    """The source data are obligations, never labels produced by a known formula."""
    samples: list[tuple[str, int]] = []
    widths: set[int] = set()
    sources = []
    for t in tasks:
        check(t.get("task") == "retain" and t.get("lost") == 1, "需要原有的缺一列交接任务")
        result = inquire(t)
        check(result["status"] == "split", "原任务没有给出可用的一位划分")
        tags = result["question"]["tags"]
        width = len(t["fields"])
        check("0" * width in tags, "缺少用于对齐两种记号方向的全零记录")
        zero = tags["0" * width]
        samples.extend((x, int(y != zero)) for x, y in tags.items())
        widths.add(width)
        sources.append(
            {
                "scope": t["scope"],
                "width": width,
                "rows": len(tags),
                "conflicts": len(result["conflicts"]),
            }
        )
    check(bool(sources), "没有交接材料")
    live = compatible(samples)
    winners = smallest(live)
    info = {"sources": sources, "fits": len(live), "simplest": len(winners)}
    if not winners:
        return {**info, "status": "unknown", "reason": "outside_search"}
    if len(winners) != 1 or len(widths) < 2:
        return {
            **info,
            "status": "ambiguous",
            "research": question(winners) or {"need": "different_width"},
        }
    m = programs()[winners[0]]
    proof = certify(m)
    return {
        **info,
        "status": "certified" if proof["all_widths"] else "refuted",
        "program": m.describe(),
        "proof": proof,
    }


def recover(program: Machine, incomplete: str, tag: int) -> Data:
    """Try both possible completions. A missing coordinate must be identified."""
    check(isinstance(incomplete, str) and set(incomplete) <= {"0", "1", "?"}, "输入仅允许 0、1 和 ?")
    check(type(tag) is int and tag in (0, 1), "需要二值记号")
    if incomplete.count("?") != 1:
        return {"status": "unknown", "reason": "outside_obligation"}
    candidates = [incomplete.replace("?", v) for v in "01"]
    fits = [x for x in candidates if program.run(x) == tag]
    if len(fits) != 1:
        return {"status": "unknown", "reason": "ambiguous_or_inconsistent"}
    return {"status": "recovered", "word": fits[0]}
