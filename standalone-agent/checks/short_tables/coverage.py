"""Check all nonconstant Boolean functions up to four positions, outside the agent."""

from __future__ import annotations

from collections import Counter
from hashlib import sha256

from discovery.record import Data, encode
from short_table import expression, suggest
from ..concepts.oracle import require
from ..transfer_review.far import interpret, mask


def exhaustive(n: int) -> Data:
    require(2 <= n <= 4, "bounded enumeration")
    words = [format(i, f"0{n}b") for i in range(1 << n)]
    available = both = 0
    omitted: list[int] = []
    sizes: Counter[int] = Counter()
    steps: Counter[int] = Counter()
    record = sha256()

    def shape(term: object) -> tuple[int, int]:
        if type(term) is int:
            require(1 <= term <= n, "unknown term")
            return 1, 0
        require(isinstance(term, list) and term[0] in ("and", "or", "xor", "not"), "unsafe syntax")
        assert isinstance(term, list)
        parts = [shape(t) for t in term[1:]]
        require(len(parts) == (1 if term[0] == "not" else 2), "arity")
        return 1 + sum(z for z, k in parts), 1 + max(k for z, k in parts)

    full = mask(n)
    for code in range(1, full):
        rows = [[x, (code >> i) & 1] for i, x in enumerate(words)]
        proposals = suggest(rows)
        _, lookups = expression(n, code)
        steps[lookups] += 1
        record.update((encode(proposals) + "\n").encode("ascii"))
        if not proposals:
            if len(omitted) < 4:
                omitted.append(code)
            continue
        available += 1
        readings = set()
        first: int | None = None
        for expr in proposals:
            length, depth = shape(expr)
            require(length <= 24 and depth <= 5, "insufficient room for binding")
            value = interpret(expr, n)
            require(value in (code, code ^ full), "false table")
            readings.add(value)
            first = length if first is None else min(first, length)
        assert first is not None
        sizes[first] += 1
        both += int(len(readings) == 2)
    return {
        "width": n,
        "total": full - 1,
        "represented": available,
        "both": both,
        "direct": steps[0],
        "lookups": sum(k * v for k, v in steps.items()),
        "worst": max(steps),
        "first_omitted": omitted,
        "size": {str(k): v for k, v in sorted(sizes.items())},
        "stream": record.hexdigest(),
    }


if __name__ == "__main__":
    for width in (2, 3, 4):
        print(encode(exhaustive(width)), flush=True)
