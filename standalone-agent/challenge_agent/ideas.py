"""Bounded experiments suggested by the proposals, independent of reference answers."""
from __future__ import annotations
from collections import Counter
from difflib import SequenceMatcher
from fractions import Fraction
from itertools import combinations, permutations
import json
import re
import string

from discovery.record import digest, encode

# Literal fragments are suggestions only. They are never evaluated as programs.
QUOTED = re.compile(r""""(?:[^"\\\n]|\\.){1,12}"|'(?:[^'\\\n]|\\.){1,12}' """.strip())


def remaining_split(slate, ids, asked, offers, balance):
    """Separate original pairs which no earlier test has distinguished.

    Earlier disqualifications still stand. The additional question may expose
    a separate mistake shared by all survivors.
    """
    matrix = [[encode(c) for c in f.cells] for f in slate]
    twins = [
        (i, j) for i, j in combinations(ids, 2) if all(matrix[i][k] == matrix[j][k] for k in asked)
    ]
    rank = []
    for k, o in enumerate(offers):
        if o.cost > balance or k in asked:
            continue
        split = [(i, j) for i, j in twins if matrix[i][k] != matrix[j][k]]
        gain = sum(max(1, 4 - i) * max(1, 4 - j) for i, j in split)
        if gain:
            rank.append((Fraction(gain, o.cost), -o.cost, digest(o.point), k, split))
    if rank:
        value, _, _, k, pairs = max(rank)
        return dict(index=k, pairs=pairs, per_credit=str(value))
    return None


def proposals(public, bodies, field, prefix, permit):
    """Only suggest short string edits. The owner supplies a separate allow rule."""
    seen = set()
    for src in bodies:
        for token in QUOTED.findall(src):
            try:
                v = json.loads('"' + token[1:-1] + '"')
            except ValueError:
                continue
            if len(v) == 1 and v in string.punctuation:
                seen.add(v)
    unique = set()
    for r in public:
        x = r["input"]
        if not isinstance(x, dict) or not isinstance(x.get(field), str):
            continue
        s = x[field]
        for pos in (0, len(s) // 2):
            for mark in sorted(seen):
                candidate = {**x, field: prefix + s[:pos] + mark + s[pos:]}
                key = encode(candidate)
                if key not in unique and permit(candidate):
                    yield candidate
                    unique.add(key)
                    if len(unique) >= 18:
                        return


def splice(bodies, limit=4):
    """Propose transfers of one repeated edit. The verifier retains veto power."""
    seen = {b.strip() for b in bodies}
    count = 0
    for i, j in permutations(range(len(bodies)), 2):
        a, b = bodies[i], bodies[j]
        if max(len(a), len(b)) > 4000:
            continue
        changes = Counter(
            (a[x:y], b[u:v])
            for op, x, y, u, v in SequenceMatcher(None, a, b, autojunk=False).get_opcodes()
            if op != "equal"
        )
        if len(changes) != 1:
            continue
        (old, new), n = next(iter(changes.items()))
        if n < 2 or len(old) < 4 or a.replace(old, new) != b:
            continue
        for k, c in enumerate(bodies):
            if k in (i, j) or old not in c:
                continue
            idea = c.replace(old, new).strip()
            if not idea or idea in seen or len(idea) > 8000:
                continue
            seen.add(idea)
            yield idea, dict(pair=[i, j], base=k, old=old, new=new, occurrences=n)
            count += 1
            if count >= limit:
                return
