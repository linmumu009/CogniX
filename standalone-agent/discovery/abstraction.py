"""Learn a variable by aligning repeated pieces of a proposed coordinate expression."""

from __future__ import annotations

from .features import BINARY, FOLDS, Expr, Rule, Data, export, load_expr, size, window


def leaves(e: Expr) -> set[int]:
    if isinstance(e, tuple):
        return set().union(*(leaves(child) for child in e[1:]))
    return {e} if isinstance(e, int) else set()


def shift(e: Expr, base: int) -> Expr:
    if isinstance(e, tuple):
        return (e[0], *(shift(child, base) for child in e[1:]))
    assert isinstance(e, int)
    return ("i" if e > 0 else "j") + str(abs(e) - base + 1)


def abstract(roots: tuple[Expr, ...]) -> tuple[Expr, ...]:
    """Generalize repeated subtrees translated by a common distance from either end."""
    groups: dict[Expr, set[int]] = {}

    def visit(e: Expr) -> None:
        if not isinstance(e, tuple) or e[0] in FOLDS:
            return
        for child in e[1:]:
            visit(child)
        if e[0] not in BINARY or window(e) or size(e) >= 25:
            return
        pos = leaves(e)
        if len(pos) < 2:
            return
        offsets = list(map(abs, pos))
        if max(offsets) - min(offsets) >= 8:
            return
        start = min(offsets)
        template = shift(e, start)
        groups.setdefault(template, set()).add(start)

    for expr in roots:
        visit(expr)
    out = []
    for pattern, starts in groups.items():
        if len(starts) > 1:
            for op in FOLDS:
                try:
                    out.append(load_expr([op, export(pattern)]))
                except ValueError:
                    # Adding a binder may put an otherwise valid proposal over the depth limit.
                    continue
    return tuple(sorted(set(out), key=lambda e: (size(e), repr(e))))[:12]


def challenge(
    candidate: Rule, rival: Rule | None, words: list[str], permitted: list[int]
) -> Data | None:
    """Look for an extrapolation on which a fixed map and a variable map disagree."""
    if rival is None or candidate == rival:
        return None

    def differs(x: str) -> bool:
        return candidate.predict(x) != rival.predict(x)

    x = next((x for x in words if differs(x)), None)
    if x is None:
        # Finite counterexample search; no universal equivalence claim.
        for n in range(len(words[0]), min(10, len(words[0]) + 2) + 1):
            x = next((w for i in range(1 << n) if differs(w := format(i, f"0{n}b"))), None)
            if x is not None:
                break
    if x is None:
        return None
    return {
        "input": x,
        "predictions": [candidate.predict(x), rival.predict(x)],
        "alternative": rival.describe(),
        "authorized": len(x) in permitted,
    }
