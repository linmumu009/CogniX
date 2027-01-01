"""Choose one approved probe per independent block. Cannot import grader or answers."""
from __future__ import annotations

from deliberation.choice import features, distance
from discovery.record import digest, encode

RULES = ("input", "dissent", "joint")


def choose(points, history, answers, originals):
    if len(points) != 16 or len(answers) != 16 or any(len(a) != 16 for a in originals):
        raise ValueError("incomplete question block")
    if len(set(map(encode, points))) != 16:
        raise ValueError("repeated question")

    def shape(x, y=None, both=False):
        f = set(features(x, "input"))
        if both:
            f.update(features(y, "output"))
        return f

    known = [shape(r["input"]) for r in history]
    joint = [shape(r["input"], r["output"], True) for r in history]
    scores = []
    for i, (p, cell) in enumerate(zip(points, answers, strict=True)):
        current = cell["value"]["result"] if "value" in cell else cell
        base = shape(p)
        combined = shape(p, current, True)
        distance_in = min(distance(base, k) for k in known)
        distance_io = min(distance(combined, k) for k in joint)
        gap = sum(encode(cell) != encode(v[i]) for v in originals)
        scores.append((distance_in, gap, distance_io, digest(p)))
    key = {
        "input": lambda a: (a[0], a[3]),
        "dissent": lambda a: (a[1], a[0], a[3]),
        "joint": lambda a: (a[2], a[0], a[3]),
    }
    return {rule: max(range(16), key=lambda j: key[rule](scores[j])) for rule in RULES}
