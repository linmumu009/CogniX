"""Targeted contrasts and pair coverage when the caller explicitly declares a finite domain."""

from itertools import combinations, product
from math import prod

from discovery.record import digest, encode
from premise_agent.domain import changes, accepts
from premise_agent.review import examine
from premise_agent.search import Search


def domain(spec, limit=4096):
    """Only flat, closed objects with explicit enum values. Never infer completeness from a log."""
    if spec.get("type") != "object" or spec.get("additionalProperties") is not False:
        raise ValueError("the caller needs a closed finite object")
    fields = sorted(spec["properties"])
    if (
        not fields
        or len(fields) > 12
        or fields != sorted(spec["required"])
        or set(spec) != {"type", "properties", "required", "additionalProperties"}
    ):
        raise ValueError("each field must be required")
    choices = [spec["properties"][k] for k in fields]
    if not all(set(s) == {"enum"} and isinstance(s["enum"], list) and s["enum"] for s in choices):
        raise ValueError("explicit nonempty enums needed")
    if prod(len(s["enum"]) for s in choices) > limit:
        raise ValueError("domain too large")
    values = [s["enum"] for s in choices]
    for options in values:
        if any(type(v) not in (bool, int, str, type(None)) for v in options):
            raise ValueError("only scalar enum values")
        if len(set(map(encode, options))) != len(options):
            raise ValueError("duplicate values")
    return [dict(zip(fields, row, strict=True)) for row in product(*values)]


def pairs(x):
    pinned = [(k, encode(v)) for k, v in sorted(x.items())]
    return set(combinations(pinned, 2))


def difference(before, after):
    return {k for k in before if encode(before[k]) != encode(after[k])}


class Contrast:
    """Explore a confirmed failing call's neighbors first, then cover novel field pairs."""

    def __init__(self, job, before, after, previous=(), witness=None):
        points = domain(job.spec)
        self.search = Search(job, before, after, previous)
        self.skip = self.search.skip
        self.points = [x for x in points if encode(x) not in self.skip]
        self.base = self.search.known
        if any(not accepts(job.spec, x) for x in self.base):
            raise ValueError("out of scope history")
        if witness is not None and encode(witness) not in set(map(encode, previous)):
            raise ValueError("this witness was never checked")
        self.witness = witness
        self.touched = {k for k, n in self.search.reads.items() if n}

    def choose(self, kind, count, existing=(), seed=0):
        if kind != "local":
            raise ValueError("local only")
        used = {encode(r["input"]) for r in existing}
        pool = [(x, encode(x), pairs(x), digest([seed, x])) for x in self.points]
        prior = self.base + [r["input"] for r in existing]
        covered = set().union(*(pairs(x) for x in prior))
        varied = set()
        if self.witness is not None:
            for r in existing:
                varied.update(difference(self.witness, r["input"]))
        selected = []
        while len(selected) < count:
            nearby = self.witness is not None and len(existing) + len(selected) < 3
            remaining = [v for v in pool if v[1] not in used]
            if not remaining:
                break

            def score(row):
                x, _, features, tie = row
                gain = len(features - covered)
                if not nearby:
                    return (-gain, tie)
                d = difference(self.witness, x)
                return (len(d), not bool(d - varied), not bool(d & self.touched), -gain, tie)

            x, key, features, _ = min(remaining, key=score)
            original = self.search.job.points()
            i = min(range(len(original)), key=lambda j: len(difference(original[j], x)))
            first = changes(original[i], x)[0]
            row = self.search.describe(i, first, x, "neighbor" if nearby else "pair")
            row["new_pairs"] = len(features - covered)
            if self.witness is not None:
                d = difference(self.witness, x)
                varied.update(d)
                row["from_witness"] = sorted(d)
            selected.append(row)
            used.add(key)
            covered.update(features)
        return selected


def contrast(bench, before, code, previous=(), witness=None):
    selector = Contrast(bench.job, before, code, previous, witness)
    result = examine(bench, code, selector, "local", None)
    result["policy"] = "neighborhood" if witness is not None else "cover"
    return result
