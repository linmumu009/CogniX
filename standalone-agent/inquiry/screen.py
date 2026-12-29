"""Questions for an independently settable binary system. No table of possible rules."""

from __future__ import annotations

from functools import lru_cache
from itertools import combinations

from decision_agent.model import fields, integer

from .probe import read_seen
from .records import Data, check


@lru_cache(maxsize=8)
def design(n: int) -> tuple[str, ...]:
    rows = ["0" * n, "1" * n]
    for bit in range(n.bit_length()):
        row = "".join(str((i >> bit) & 1) for i in range(1, n + 1))
        rows.extend((row, row.translate(str.maketrans("01", "10"))))
    return tuple(rows)


@lru_cache(maxsize=2)
def extensions(n: int) -> tuple[str, ...]:
    """Complete all three-column projections, without enumerating triples.

    Three different column indices give two different nonzero differences
    from the first index. Two bit positions suffice to distinguish them.
    On those positions a constant, one coordinate, or the XOR of the two
    (and their complements) realizes every labeling of the three indices.
    The constants and single coordinates are already in the initial design.
    """
    planes = [int(row, 2) for row in design(n)[2::2]]
    extra = []
    for a, b in combinations(planes, 2):
        row = format(a ^ b, f"0{n}b")
        extra.extend(sorted((row, row.translate(str.maketrans("01", "10")))))
    return tuple(extra)


def screen(raw: Data, given: dict[str, int], left: int) -> Data:
    fields(raw, "screen", "task scope size premise seen budget")
    n = integer(raw["size"], "size", 2)
    check(n <= 10_000, "最多 10000 个开关")
    seen = read_seen(given, n)
    closed = raw["premise"] == "at-most-two"
    check(closed or raw["premise"] == "open", "请明确是否保证最多两个相关开关")
    plan = design(n)
    info = {"premise": raw["premise"], "reads_known": len(seen)}

    def ask(x: str, text: str, **extra: object) -> Data:
        q = {"input": x, "text": text, "cost": 1, **extra}
        if not left:
            return {**info, "status": "over_budget", "research": q}
        return {**info, "status": "ask", "question": q}

    for i, x in enumerate(plan):
        if x not in seen:
            return ask(
                x,
                "这次组合会让结果改变吗？同时覆盖尚未比较的开关取值。",
                stage="coverage",
                index=i,
                branches={
                    str(y): "contrast" if 1 - y in seen.values() else "continue" for y in (0, 1)
                },
            )

    def conflict(reason: str, **details: object) -> Data:
        return {
            **info,
            "status": "conflict",
            "reason": reason,
            "research": {"text": "现有证据超出了两列解释。需复核哪些读数或联合作用？", **details},
        }

    a = plan[0]
    b = next((r for r in plan if seen[r] != seen[a]), None)
    relevant: list[int] = []
    if b is not None:
        while True:
            diff = [i for i in range(n) if a[i] != b[i]]
            if len(diff) == 1:
                pivot = diff[0]
                break
            cut = diff[len(diff) // 2]
            mid = b[:cut] + a[cut:]
            if mid not in seen:
                return ask(
                    mid,
                    f"两个相反结果相差 {len(diff)} 列，替换其中一半后哪一侧仍有反例？",
                    stage="bisect",
                    pair=[a, b],
                    branches={str(seen[a]): "right", str(seen[b]): "left"},
                )
            if seen[mid] == seen[a]:
                a = mid
            else:
                b = mid

        # With the pivot fixed to v, every nonconstant row is the second
        # variable or its inversion. The changed positions spell out its index.
        relevant.append(pivot)
        for v in (0, 1):
            difference = 0
            for k in range(n.bit_length()):
                row = plan[2 + 2 * k]
                if int(row[pivot]) != v:
                    row = plan[3 + 2 * k]
                if seen[row] != seen[plan[v]]:
                    difference |= 1 << k
            if difference:
                other = ((pivot + 1) ^ difference) - 1
                if not 0 <= other < n or (len(relevant) == 2 and other != relevant[1]):
                    return conflict("incompatible_columns", pivot=pivot + 1)
                if len(relevant) == 1:
                    relevant.append(other)

    relevant.sort()
    table: dict[str, int] = {}
    example: dict[str, str] = {}
    for x in dict.fromkeys((*plan, *seen)):
        key = "".join(x[i] for i in relevant)
        if key in table and seen[x] != table[key]:
            return conflict(
                "failed_prediction", pair=[example[key], x], columns=[i + 1 for i in relevant]
            )
        table[key] = seen[x]
        example[key] = x
    assert len(table) == 2 ** len(relevant)
    candidate = {"columns": [i + 1 for i in relevant], "table": table}
    if not closed and len(seen) < 1 << n:
        # Deliberately test the coverage assumption before falling back to
        # direct readings. Even complete triple coverage is no global proof.
        fresh = next((row for row in extensions(n) if row not in seen), None)
        aim = "triple_coverage"
        if fresh is None:
            aim = "unseen_input"
            fresh = next(x for i in range(len(seen) + 1) if (x := format(i, f"0{n}b")) not in seen)
        key = "".join(fresh[i] for i in relevant)
        question = {
            "text": "有未覆盖的组合。保持候选相关列不变，改变其余列，输出是否仍相同？",
            "stage": "challenge",
            "aim": aim,
            "pair": [example[key], fresh],
            "input": fresh,
            "prediction": table[key],
            "cost": 1,
            "branches": {str(table[key]): "continue", str(1 - table[key]): "withdraw"},
        }
        if left:
            return {**info, "status": "ask", "candidate": candidate, "question": question}
        return {
            **info,
            "status": "unknown",
            "reason": "unproven_scope",
            "candidate": candidate,
            "research": question,
        }
    return {**info, "status": "settled", "answer": candidate}
