"""Recheck each prefix and its possible continuations without using the ranking code."""

from __future__ import annotations

from fractions import Fraction
from typing import Callable

from concepts import Book, Session

from .cases import Data


def require(value: object, message: str) -> None:
    if not value:
        raise AssertionError(message)


def evaluate(desc: Data, word: str) -> int:
    state = desc["start"]
    for digit in word:
        state = desc["next"][state][int(digit)]
    return desc["output"][state]


def decision(t: Data, paid: dict[str, int]) -> tuple[object, list[int]]:
    size = len(t["items"])
    low = sum(paid.values())
    high = size - len(paid) + low
    goal = t.get("goal", "detail")
    if goal == "detail":
        answer: object = paid if len(paid) == size else None
    else:
        k = goal["at_least"]
        answer = True if k <= low else False if k > high else None
    return answer, [low, high]


def check_result(t: Data, paid: dict[str, int], out: Data, truth: list[int]) -> None:
    full = {r["id"]: v for r, v in zip(t["items"], truth, strict=True)}
    require(all(full[k] == v for k, v in paid.items()), "changed measurement")
    want, _ = decision(t, full)
    require(out["status"] == "settled" and out["answer"] == want, "incorrect final answer")
    proof = out["evidence"]
    require(set(proof) <= paid.keys() and len(set(proof)) == len(proof), "unpaid evidence")
    cited = {k: full[k] for k in proof}
    require(decision(t, cited)[0] == want, "certificate insufficient")
    if t.get("goal", "detail") == "detail":
        require(len(cited) == len(full), "incomplete audit")
    else:
        k = t["goal"]["at_least"]
        require(len(cited) == (k if want else len(full) - k + 1), "redundant evidence")


def check_binding(t: Data, m: Data | None, paid: dict[str, int], actual: Data) -> None:
    if m is None:
        require(actual == {"state": "none"}, "used untested experience")
        return
    keys = t["fields"]
    words = {r["id"]: r["x"] for r in t["items"]}
    views: list[str | None] = [None]
    if len(keys) > 1:
        views += keys
    eliminations = {r["omit"]: r for r in actual["rejected"]}
    live = []
    for view in views:
        wrong = []
        for k, y in paid.items():
            x = words[k]
            if view is not None:
                j = keys.index(view)
                x = x[:j] + x[j + 1 :]
            predicted = evaluate(m, x)
            if predicted != y:
                wrong.append((k, predicted, y))
        if wrong:
            w = eliminations.pop(view)
            require((w["item"], w["prediction"], w["actual"]) in wrong, "false rejection")
        else:
            live.append(view)
    expected = (
        "original"
        if None in live
        else "withdrawn"
        if not live
        else "rebound"
        if len(live) == 1
        else "competing"
    )
    require(not eliminations and actual["state"] == expected, "bad applicability decision")
    require(actual["possible_omissions"] == [v for v in live if v is not None], "missed binding")


def exercise(
    t: Data,
    measure: Callable[[int], int],
    *,
    book: Book | None = None,
    session: Session | None = None,
    inspect_views: bool = False,
) -> tuple[Data, Session]:
    if session is None:
        session = (book or Book()).start(t)
    ids = [r["id"] for r in t["items"]]
    costs = {r["id"]: r.get("cost", 1) for r in t["items"]}
    paid: dict[str, int] = {}
    steps = []
    before = session.result()
    prior = before["initial_memory"]
    rule = prior.get("program") if prior["state"] == "tested" else None
    if "program" in prior:
        require(
            before["initial_forecast"]
            == {r["id"]: evaluate(prior["program"], r["x"]) for r in t["items"]},
            "missing advance predictions",
        )
    last = None
    while True:
        out = session.decide()
        charge = sum(costs[k] for k in paid)
        require(
            out["spent"] == charge and out["remaining"] == t["budget"] - charge >= 0, "accounting"
        )
        answer, bounds = decision(t, paid)
        require(
            out["bounds"] == bounds and ("answer" in out) == (answer is not None),
            "forecast used as proof",
        )
        if last is not None:
            require(
                last["binding"] == out["binding"]["state"] and last["reserve"] == out["reserve"],
                "changed plan",
            )
        if inspect_views or answer is not None:
            check_binding(t, rule, paid, out["binding"])
        if answer is not None:
            require(
                out["answer"] == answer and out["status"] == "settled" and "question" not in out,
                "unnecessary or wrong decision",
            )
            break
        require(
            out["status"] == "ask" and out["reserve"] == sum(costs.values()) - charge,
            "unsafe reserve",
        )
        q = out["question"]
        k = q["item"]
        require(
            k not in paid and k not in t.get("blocked", []) and costs[k] == q["cost"],
            "illegal read",
        )
        require((rule is not None or q["method"] not in ("reuse", "adapt")), "leaked memory")
        if out["binding"]["state"] == "withdrawn":
            require(q["method"] not in ("reuse", "adapt"), "continued after withdrawal")
        for y in (0, 1):
            predicted = q["branches"][str(y)]
            a, b = decision(t, {**paid, k: y})
            require(
                predicted["bounds"] == b and predicted["settled"] == (a is not None), "bad branch"
            )
            require(
                predicted["reserve"] == (0 if a is not None else out["reserve"] - costs[k]),
                "bad bill",
            )
        idx = ids.index(k)
        value = measure(idx)
        last = q["branches"][str(value)]
        steps.append([idx, value, q["method"]])
        session.receive({"ticket": q["ticket"], "value": value})
        paid[k] = value
    return {
        "steps": steps,
        "verdict": out,
        "paid": paid,
        "forecast": before["initial_forecast"],
    }, session


def simple(
    t: Data, measure: Callable[[int], int], examples: list[tuple[Fraction, int]]
) -> list[int]:
    """Cheapest-first if empty. Otherwise predict by nearest historical fraction of ones."""
    rows = t["items"]
    costs = [r["cost"] for r in rows]
    if examples:
        rates = []
        for r in rows:
            p = Fraction(r["x"].count("1"), len(r["x"]))
            near = min(abs(p - f) for f, _ in examples)
            votes = [y for f, y in examples if abs(p - f) == near]
            rates.append(Fraction(sum(votes), len(votes)))
    need = t["goal"]["at_least"]
    fail = len(rows) - need + 1
    trace: list[int] = []
    while need and fail:

        def priority(i: int) -> tuple:
            if not examples:
                return (costs[i], i)
            p = rates[i]
            return (-(p / need + (1 - p) / fail) / costs[i], costs[i], i)

        pick = min((i for i in range(len(rows)) if i not in trace), key=priority)
        trace.append(pick)
        y = measure(pick)
        need -= y
        fail -= 1 - y
    return trace
