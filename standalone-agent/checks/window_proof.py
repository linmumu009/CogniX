"""Post-hoc equivalence of the recorded E-H formulas and their specified laws, for n >= 4.

This checker has access to the examiner and the sealed results. Nothing here
is used by the learner or for publication decisions.
"""

from __future__ import annotations

from typing import Any

from discovery.record import Data, digest, load
from .concepts.oracle import require
from .discovery import release
from .relations import __main__ as earlier, cases
from .short_tables import __main__ as later

PARENT = "76aae5472628961948f6cb1321b7a8e10340c32ed073759f05d2d5f12481e30c"
WORDS = tuple(format(i, "04b") for i in range(16))
INITIAL = {"any": 0, "all": 1, "odd": 0, "even": 1}


def step(mode: str, previous: int, bit: int) -> int:
    if mode == "any":
        return previous | bit
    if mode == "all":
        return previous & bit
    if mode == "odd":
        return previous ^ bit
    if mode == "even":  # An even number of zero windows so far.
        return previous ^ (1 - bit)
    raise ValueError("unknown fold")


def evaluate(expr: Any, bits: dict[Any, int]) -> int:
    if type(expr) in (int, str):
        require(expr in bits, "outside the certified coordinates")
        return bits[expr]
    require(isinstance(expr, list) and len(expr) in (2, 3), "bad node")
    op, left, *right = expr
    a = evaluate(left, bits)
    if op == "not" and not right:
        return 1 - a
    require(op in ("and", "or", "xor") and len(right) == 1, "unsupported term")
    b = evaluate(right[0], bits)
    return {"and": a & b, "or": a | b, "xor": a ^ b}[op]


def prove_scan(feature: Any, table: list[int], mode: str, code: int) -> None:
    """Show that the output table intertwines the two single-bit transitions."""
    fold, expr = feature
    require(fold in ("any", "all", "odd") and sorted(table) == [0, 1], "unsupported scan")
    require(table[INITIAL[fold]] == INITIAL[mode], "incorrect initial state")
    # Check the span explicitly. The evaluator also rejects every nonlocal reference.
    require(uses_fourth(expr), "incorrect window size")
    for i, word in enumerate(WORDS):
        bits = {f"i{j}": int(v) for j, v in enumerate(word, 1)}
        reading = evaluate(expr, bits)
        target = (code >> i) & 1
        for state in (0, 1):
            actual = table[step(fold, state, reading)]
            expected = step(mode, table[state], target)
            require(actual == expected, f"failed transition from {state} on {word}")


def uses_fourth(expr: Any) -> bool:
    return any(map(uses_fourth, expr[1:])) if isinstance(expr, list) else expr == "i4"


def reduction(family: str, side: int) -> tuple[str, int]:
    """In F the windows reverse order, each word is transformed, then the output flips."""
    require(family in ("ordered_scan", "selector_scan", "guarded_vote", "turn"), "unknown scan")
    parity = family == "ordered_scan" or (family == "turn" and side == 1)
    mode = ("odd", "even")[side] if parity else ("any", "all")[side]
    truth = cases.truth(family, side)
    return mode, sum(truth(w) << i for i, w in enumerate(WORDS))


def prove_case(rule: Data, family: str, side: int) -> int:
    """Discharge endpoint cases directly, or hold the endpoints fixed for an induction."""
    features, table = rule["features"], rule["table"]
    if family not in ("ordered_edges", "lex_edges", "mixed"):
        (single,) = features
        prove_scan(single, table, *reduction(family, side))
        return 1
    truth = cases.truth(family, side)
    for e in WORDS:
        ends = {i: int(d) for i, d in zip((1, 2, -2, -1), e, strict=True)}
        if family == "mixed":
            edge, scan = features
            start = 2 * evaluate(edge, ends)
            # Remove the fixed endpoint comparison and final output flip.
            polarity = int(e[1] == e[2]) ^ side
            decoded = [v ^ polarity for v in table[start : start + 2]]
            marker = "0110" if side else "1001"
            prove_scan(scan, decoded, "any", 1 << int(marker, 2))
        else:
            index = 0
            for term in features:
                index = 2 * index + evaluate(term, ends)
            require(table[index] == truth(e), "different endpoint function")
    return 16 if family == "mixed" else 0


def run() -> dict[str, int]:
    plan = later.validate()
    report = load(later.REPORT)
    require(
        digest(report) == PARENT and digest(plan) == report["registration"],
        "different results",
    )
    prior = load(earlier.REPORT)
    extra = edges = scans = skipped = count = 0
    for side, tag in enumerate(earlier.ROUNDS):
        rows = earlier.read(tag, "trials")
        require(digest(rows) == prior["trials"][tag]["detail"], "different E/F results")
        for row in rows:
            rule = row["agent"]["waves"][0]["tested"]
            if rule is None:
                skipped += 1
                continue
            n = prove_case(rule, row["family"], side)
            edges += int(n == 0)
            scans += n
            extra += int(row["extra"])
            count += 1
    require((count, skipped, extra) == (13, 5, 3), "changed E/F coverage")
    previous = count
    for tag in later.ROUNDS:
        path = later.HERE / f"round-{tag}-trials.jsonl"
        rows = [release.parse_json(line) for line in path.read_text("utf8").splitlines()]
        require(digest(rows) == report["rounds"][tag]["detail"], "different G/H results")
        for row in rows:
            rule = row["with"]["waves"][0]["tested"]
            (single,) = rule["features"]
            prove_scan(single, rule["table"], row["mode"], row["code"])
            count += 1
            scans += 1
    require(count == 77, "missing published rules")
    return {
        "rules": count,
        "model_gains": extra,
        "unlearned": skipped,
        "new_tables": count - previous,
        "endpoint_checks": edges * len(WORDS),
        "initial_states": scans,
        "transitions": scans * 2 * len(WORDS),
    }


if __name__ == "__main__":
    print("Equivalent for all lengths >= 4 under the specified laws", run())
