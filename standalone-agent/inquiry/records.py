"""Retrospective decisions. Record identifiers are never available as predictors."""

from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass
from itertools import combinations
from typing import Any, Callable, Iterable, TypeVar

from decision_agent.model import fields, name, names

Data = dict[str, Any]
T = TypeVar("T")


def check(ok: bool, msg: str) -> None:
    if not ok:
        raise ValueError(msg)


def bits(key: Any, size: int) -> str:
    check(
        isinstance(key, str) and len(key) == size and set(key) <= {"0", "1"}, f"需要长度为 {size} 的二值串"
    )
    return key


def columns(raw: Any, limit: int, minimum: int = 1) -> tuple[str, ...]:
    keys = names(raw, "fields")
    check(minimum <= len(keys) <= limit, f"字段数应在 {minimum} 到 {limit} 之间")
    return tuple(raw)


def project(x: str, indices: Iterable[int]) -> str:
    return "".join(x[i] for i in indices)


def shrink(items: Iterable[T], conflict: Callable[[list[T]], bool]) -> list[T]:
    """Deletion-minimal witness for an upward-closed failure, not minimum size."""
    result = list(items)
    for i in reversed(range(len(result))):
        smaller = result[:i] + result[i + 1 :]
        if smaller and conflict(smaller):
            result = smaller
    return result


@dataclass(frozen=True)
class Record:
    ref: str
    x: str
    ok: frozenset[str]


@dataclass(frozen=True)
class History:
    columns: tuple[str, ...]
    actions: frozenset[str]
    records: tuple[Record, ...]
    missing: tuple[str, ...]

    @classmethod
    def parse(cls, raw: Data) -> History:
        keys = columns(raw["fields"], 12)
        acts = names(raw["actions"], "actions", allow_empty=False)
        check(len(acts) <= 128, "最多 128 个行动")
        rows = raw["records"]
        check(isinstance(rows, list) and 1 <= len(rows) <= 256, "需要 1 至 256 条复核记录")
        records, missing, seen = [], [], set()
        for r in rows:
            fields(r, "record", "id x", "ok")
            ref = name(r["id"], "record.id")
            check(ref not in seen, "重复的记录编号")
            seen.add(ref)
            x = bits(r["x"], len(keys))
            if r.get("ok") is None:
                missing.append(ref)
                continue
            ok = names(r["ok"], "record.ok")
            check(ok <= acts, "未声明的行动")
            records.append(Record(ref, x, ok))
        return cls(keys, acts, tuple(records), tuple(missing))

    def incomplete(self) -> Data:
        return {
            "status": "unknown",
            "reason": "missing_review",
            "questions": [
                {"kind": "review", "records": list(self.missing), "text": "这些记录有哪些经过独立验收的合格行动？"}
            ],
        }


def best(rows: list[Record], actions: frozenset[str]) -> tuple[int, list[str]]:
    counts = Counter(a for row in rows for a in row.ok)
    hits = max(counts.values(), default=0)
    return len(rows) - hits, sorted(a for a in actions if counts[a] == hits)


def group(rows: Iterable[Record], indices: tuple[int, ...]) -> dict[str, list[Record]]:
    out: dict[str, list[Record]] = defaultdict(list)
    for row in rows:
        out[project(row.x, indices)].append(row)
    return dict(sorted(out.items()))


def disjoint(sets: Iterable[Iterable[str]]) -> bool:
    return not set.intersection(*(set(s) for s in sets))


def refine(h: History, focus: tuple[int, ...], optimum: int) -> tuple[int, ...]:
    """Find the fewest extra columns recovering the attainable empirical error."""
    unseen = tuple(i for i in range(len(h.columns)) if i not in focus)
    for width in range(1, len(unseen) + 1):
        for extra in combinations(unseen, width):
            groups = group(h.records, focus + extra)
            if sum(best(rows, h.actions)[0] for rows in groups.values()) == optimum:
                return extra
    raise AssertionError("the original columns must recover the original optimum")


def review(raw: Data) -> Data:
    fields(raw, "review", "task scope fields actions records focus policy")
    h = History.parse(raw)
    focus = names(raw["focus"], "focus")
    check(focus <= set(h.columns), "视图包含未知字段")
    indices = tuple(h.columns.index(key) for key in raw["focus"])
    policy = raw["policy"]
    check(isinstance(policy, dict), "需要当前视图的决策表")
    for key, value in policy.items():
        bits(key, len(indices))
        check(name(value, "policy") in h.actions, "决策表中的行动未声明")
    if h.missing:
        return h.incomplete()
    views = group(h.records, indices)
    check(views.keys() <= policy.keys(), "部分视图没有当前做法")
    full = tuple(range(len(h.columns)))
    originals = group(h.records, full)
    raw_best = {x: best(rows, h.actions) for x, rows in originals.items()}
    view_best = {z: best(rows, h.actions) for z, rows in views.items()}
    failed = {z: [r.ref for r in rows if policy[z] not in r.ok] for z, rows in views.items()}
    no_action = [r.ref for r in h.records if not r.ok]
    scores = [
        sum(map(len, failed.values())),
        sum(v[0] for v in view_best.values()),
        sum(v[0] for v in raw_best.values()),
        len(no_action),
    ]
    gaps = dict(
        zip(
            ("rule", "representation", "observation", "capability"),
            (v - w for v, w in zip(scores, scores[1:] + [0])),
            strict=True,
        )
    )
    questions = []
    if gaps["rule"]:
        z = next(z for z in views if len(failed[z]) > view_best[z][0])
        new = view_best[z][1][0]
        questions.append(
            {
                "kind": "rule",
                "view": z,
                "before": policy[z],
                "alternative": new,
                "failed_before": failed[z],
                "failed_after": [r.ref for r in views[z] if new not in r.ok],
                "text": f"视图 {z or '∅'} 下，将 {policy[z]} 改为 {new}，哪些旧错误能消除？",
            }
        )
    if gaps["representation"]:
        # An extra column matters only if merged raw groups have no common best action.
        def clashes(xs: list[str]) -> bool:
            return disjoint(raw_best[x][1] for x in xs)

        for z, rows in views.items():
            xs = sorted({r.x for r in rows})
            if clashes(xs):
                break
        witness = shrink(xs, clashes)
        extra = [h.columns[i] for i in refine(h, indices, scores[2])]
        questions.append(
            {
                "kind": "representation",
                "view": z,
                "add": extra,
                "groups": [
                    {"x": x, "best": raw_best[x][1], "records": [r.ref for r in originals[x]]}
                    for x in witness
                ],
                "text": f"同一视图下没有共同的最优做法。保留 {'、'.join(extra)} 能否消除合并造成的损失？",
            }
        )
    if gaps["observation"]:

        def impossible(rows: list[Record]) -> bool:
            return disjoint(r.ok for r in rows)

        for x, rows in originals.items():
            possible = [r for r in rows if r.ok]
            if possible and impossible(possible):
                break
        witness_rows = shrink(possible, impossible)
        ids = [r.ref for r in witness_rows]
        questions.append(
            {
                "kind": "observation",
                "x": x,
                "records": ids,
                "text": f"原始输入 {x} 相同。哪项额外观测能使 {'、'.join(ids)} 不再全部同读数？",
            }
        )
    if gaps["capability"]:
        questions.append(
            {"kind": "capability", "records": no_action, "text": "即使知道实际情况也没有合格行动。还缺哪种能通过原验收的做法？"}
        )
    for q in questions:
        q["gap"] = gaps[q["kind"]]
    questions.sort(key=lambda q: -q["gap"])
    return {
        "status": "gap" if questions else "enough",
        "errors": scores,
        "gaps": gaps,
        "questions": questions,
        "coverage": len(h.records),
    }
