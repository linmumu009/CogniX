"""Induce defeasible relations from observed callers. No reference runner or task IDs here."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from difflib import SequenceMatcher
from itertools import combinations
import re

from discovery.record import digest, encode
from .domain import Job, accepts, changes, edit, mutations, path_text, walk


def features(point):
    """Deterministic, inspectable projections. Missing and false are different."""
    out = {}
    for p, x in walk(point):
        if not p:
            continue

        def put(kind, value):
            out[(p, kind)] = encode(value)

        put("value", x)
        put("present", True)
        if isinstance(x, (list, str, dict)):
            put("size", len(x))
            put("empty", not x)
            if isinstance(x, str):
                put("newline", x.endswith("\n"))
                put("blank", not x.strip())
                put("multiline", "\n" in x)
                lines = x.splitlines()[:16]
                for left, right in zip(lines, lines[1:]):
                    put("adjacent:" + encode([left[:60], right[:60]]), True)
            if isinstance(x, list):
                put("duplicates", len(set(map(encode, x))) != len(x))
        elif type(x) != bool:
            put("truthy", bool(x))
    return out


def value(f, k):
    return f.get(k, "false" if k[1].startswith(("present", "adjacent:")) else "absent")


def label(k):
    return k[1] + "(" + path_text(k[0]) + ")"


@dataclass(frozen=True)
class Relation:
    a: tuple
    b: tuple | None
    kind: str
    support: tuple

    def describe(self):
        return [self.kind, label(self.a), label(self.b) if self.b else self.support[0][0]]

    def broken(self, f):
        x = value(f, self.a)
        if self.b is None:
            return x != self.support[0][0]
        y = value(f, self.b)
        if "absent" in (x, y):
            return False
        if self.kind == "equal":
            return x != y
        # No extrapolation from an unseen category to a new binding.
        return (
            x in dict(self.support)
            and dict(self.support)[x] != y
            and y in dict((r, l) for l, r in self.support)
        )


def infer(observed):
    cols = sorted(set().union(*observed), key=label)
    samples = {k: tuple(value(f, k) for f in observed) for k in cols}
    varying = []
    rules = []
    for k, vs in samples.items():
        if len(set(vs)) == 1:
            if k[1] != "present" or len(k[0]) > 1:
                rules.append(Relation(k, None, "constant", ((vs[0],),)))
        elif "absent" not in vs:
            varying.append(k)
    for a, b in combinations(varying, 2):
        if a[0][0] == b[0][0] and (len(a[0]) != len(b[0]) or a[0] == b[0]):
            continue
        pairs = tuple(sorted(set(zip(samples[a], samples[b], strict=True))))
        if len(pairs) != len(set(samples[a])) or len(pairs) != len(set(samples[b])):
            continue
        if samples[a] == samples[b]:
            rules.append(Relation(a, b, "equal", pairs))
        elif len(pairs) * 2 <= len(observed):
            rules.append(Relation(a, b, "paired", pairs))
    return rules


def introduced(before, after):
    """A prioritization hint, never used as the proof that a line caused a defect."""
    old, new = before.splitlines(), after.splitlines()
    return {
        i + 1: new[i]
        for tag, _, _, lo, hi in SequenceMatcher(a=old, b=new, autojunk=False).get_opcodes()
        if tag in ("insert", "replace")
        for i in range(lo, hi)
        if new[i].strip()
    }


def changed_reads(before, after, spec):
    lines = introduced(before, after)
    return {
        key: [i for i, s in lines.items() if re.search(r"\b" + re.escape(key) + r"\b", s)]
        for key in sorted(spec["properties"])
    }


def pool(job):
    """Crossover and type boundaries. This entire pool is also available to fixed search."""
    points = job.points()
    visited = set(map(encode, points))
    seen = set()
    for i, x in enumerate(points):
        for path, v in walk(x):
            if not path:
                continue
            for other in points:
                if other is x:
                    continue
                vals = dict(walk(other))
                if path not in vals or encode(vals[path]) == encode(v):
                    continue
                z = edit(x, path, vals[path])
                sig = encode(z)
                if sig in visited or (i, sig) in seen or not accepts(job.spec, z):
                    continue
                seen.add((i, sig))
                yield i, path, z, "swap"
        for origin, p, z in mutations(job.spec, x):
            sig = encode(z)
            if sig not in visited and (i, sig) not in seen:
                seen.add((i, sig))
                yield i, p, z, origin


class Search:
    """Contrast selection under a hard cap. Input-only, and independent of the evaluation suite."""

    def __init__(self, job: Job, before: str, after: str, exclude=()):
        self.job = job
        self.known = [*job.points(), *exclude]
        self.skip = set(map(encode, self.known))
        self.rules = infer(list(map(features, self.known)))
        self.reads = changed_reads(before, after, job.spec)
        self.lines = introduced(before, after)
        self.candidates = []
        for i, p, z, source in pool(job):
            if encode(z) not in self.skip:
                self.candidates.append(self.describe(i, p, z, source))

    def describe(self, i, p, z, source):
        f = features(z)
        broken = [r.describe() for r in self.rules if r.broken(f)]
        broken.sort(key=lambda r: ({"equal": 0, "paired": 1, "constant": 2}[r[0]], r[1], r[2]))
        delta = changes(self.job.points()[i], z)
        lines = sorted(set(j for path in delta if path for j in self.reads[path[0]]))
        proof = {
            "control": i,
            "input": z,
            "origin": source,
            "site": path_text(p),
            "edits": list(map(path_text, delta)),
            "lines": lines[:5],
            "split": broken[:4],
            "broken": len(broken),
        }
        return proof

    def choose(self, kind, count, existing=(), seed=0):
        """Two deterministic strategies use identical ingredients, control sites and budgets."""
        out = []
        taken = {encode(r["input"]) for r in existing}
        used = defaultdict(int)
        seen = set()

        def consume(r):
            used[r["site"].split("/")[1]] += 1
            seen.update(map(encode, r["split"]))

        for r in existing:
            consume(r)
        decorated = [
            (digest([seed, r["control"], r["input"]]), r, encode(r["input"]))
            for r in self.candidates
        ]

        def merit(row):
            tie, r, _ = row
            field = r["site"].split("/")[1]
            prior = used[field]
            if kind == "fixed":
                return (prior, tie)
            if kind != "local":
                raise ValueError("unknown selector")
            spans = [a for a in r["split"] if encode(a) not in seen]
            paired = max([{"equal": 10, "paired": 7, "constant": 1}[a[0]] for a in spans] or [0])
            # Prefer one edit which breaks a repeatable association, and then broaden coverage.
            score = paired + min(2, len(spans)) + 3 * bool(r["lines"]) + 2 * (r["origin"] == "swap")
            score += 2 * (r["origin"] == "drop") - min(3, len(r["edits"]) - 1)
            return (prior * 6 - score, prior, tie)

        for _ in range(count):
            eligible = [t for t in decorated if t[2] not in taken]
            if not eligible:
                break
            _, r, signature = min(eligible, key=merit)
            out.append(r)
            taken.add(signature)
            consume(r)
        return out
