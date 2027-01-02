"""Only public domains and readings enter this module. No keys or loaders for trial data."""
from dataclasses import dataclass
from random import Random
from .domain import Domain, check
from discovery.record import encode


def fences(lo, hi):
    values = [lo, hi, 0, 1, -1, lo + 1, hi - 1, (hi + lo) // 2]
    return list(dict.fromkeys(x for x in values if lo <= x <= hi))


def edge(d, r):
    if d.kind == "integer":
        return r.choice(fences(d.low, d.high))
    if d.kind == "object":
        return {k: edge(v, r) for k, v in d.parts.items()}
    if d.kind in ("string", "array"):
        n = r.choice(fences(d.low, d.high))
        if not n:
            return d.sequence([])
        if r.randrange(2) == 0:
            return d.sequence([edge(d.item, r)] * n)
        return d.sequence(edge(d.item, r) for _ in range(n))
    return d.draw(r)


def change(d, x, r):
    """Mutate a value along a single structural axis without a list of named edge cases."""
    if d.size <= 1:
        return x
    if d.kind == "integer":
        choices = fences(d.low, d.high) + [x - 1, x + 1, -x]
        return r.choice([i for i in choices if d.low <= i <= d.high and i != x])
    if d.kind in ("boolean", "enum"):
        return d.unused(r, {d.rank(x)})
    if d.kind == "object":
        key = r.choice([k for k, v in d.parts.items() if v.size > 1])
        return {**x, key: change(d.parts[key], x[key], r)}
    z = list(x)
    n = len(z)
    actions = []
    if n:
        actions += ["cell", "repeat", "permute"]
    if n < d.high:
        actions += ["insert", "grow"]
    if n > d.low:
        actions += ["shrink"]
    action = r.choice(actions)
    i = r.randrange(n) if n else 0
    if action == "cell":
        z[i] = change(d.item, z[i], r)
    if action == "repeat":
        if n > 1:
            z[(i + 1) % n] = z[i]
        else:
            z[i] = edge(d.item, r)
    if action == "insert":
        sample = z[i] if n and r.randrange(2) else edge(d.item, r)
        z.insert(r.choice([0, i, n]), sample)
    if action == "permute":
        if r.randrange(2):
            z.reverse()
        else:
            z = z[i:] + z[:i]
    if action == "shrink":
        if r.randrange(2):
            z.pop(i)
        else:
            z = z[: r.choice([d.low, max(d.low, n // 2)])]
    if action == "grow":
        size = r.choice([min(d.high, n * 2 + 1), d.high])
        if not n:
            z.append(edge(d.item, r))
        z = (z * (size // len(z) + 1))[:size]
    return d.sequence(z)


def between(d, a, b, r):
    """Change one differing field, length or value in a contrasting pair."""
    if encode(a) == encode(b):
        return change(d, a, r)
    if d.kind == "integer":
        if abs(a - b) == 1:
            return change(d, a, r)
        return (a + b) // 2
    if d.kind == "object":
        k = r.choice([j for j in d.parts if encode(a[j]) != encode(b[j])])
        return {**a, k: between(d.parts[k], a[k], b[k], r)}
    if d.kind in ("string", "array"):
        m = min(len(a), len(b))
        if m and r.randrange(2):
            i = r.randrange(m + 1)
            return d.sequence(list(a[:i]) + list(b[i:]))
        big, small = (a, b) if len(a) > len(b) else (b, a)
        if len(big) - len(small) > 1:
            return d.sequence(big[: (len(small) + len(big)) // 2])
        if m:
            i = r.randrange(m)
            xs = list(a)
            xs[i] = b[i] if d.kind == "string" else between(d.item, a[i], b[i], r)
            return d.sequence(xs)
    return change(d, a, r)


def magnitude(n):
    return (n > 0) - (n < 0), abs(n).bit_length()


def features(d, x):
    """Coarse input descriptors, independent of field names and task semantics."""
    found = set()

    def visit(d, x, path):
        put = lambda v: found.add((path, v))
        if d.kind in ("enum", "boolean"):
            put(("choice", d.rank(x)))
        elif d.kind == "integer":
            put(("scale", magnitude(x)))
            if x in fences(d.low, d.high):
                put(("bound", x))
        elif d.kind == "object":
            for i, (k, v) in enumerate(d.parts.items()):
                visit(v, x[k], path + (i,))
        else:
            n = len(x)
            put(("length", magnitude(n)))
            if n in fences(d.low, d.high):
                put(("size", n))
            if n:
                labs = list(x) if d.kind == "string" else [encode(v) for v in x]
                put(("equal", len(set(labs)) == 1))
                put(("adjacent", any(a == b for a, b in zip(labs, labs[1:]))))
                put(("ends", labs[0] == labs[-1]))
                if d.kind == "string":
                    for c in set(x):
                        put(
                            (
                                "char",
                                c.isalpha(),
                                c.isdecimal(),
                                c.isspace(),
                                c.isascii(),
                                c.isupper(),
                            )
                        )
                    put(("first", x[0].isalpha(), x[0].isspace()))
                    put(("last", x[-1].isalpha(), x[-1].isspace()))
                else:
                    for j, v in enumerate(x):
                        visit(d.item, v, path + ((0 if j == 0 else 1 if j < n - 1 else 2),))
                    if d.item.kind == "integer" and n >= 2:
                        put(("position", x[0] < 0, abs(x[0]) >= n - 1))
                        put(("ordered", x == sorted(x)))

    visit(d, x, ())
    return frozenset(found)


def delta(a, b):
    """Output contrast; zero is evidence too. Ignore only unavailable measurements."""
    if encode(a) == encode(b):
        return 0
    if type(a) != type(b) or type(a) is bool:
        return 4
    if type(a) in (str, list, dict):
        if not a or not b:
            return 4
        return 3 if len(a) != len(b) else 1
    if type(a) in (int, float):
        return 4 if (a <= 0 < b or b <= 0 < a or a == 0 or b == 0) else 2
    return 1


@dataclass(frozen=True)
class Request:
    x: object
    why: str
    parents: tuple = ()


class Explorer:
    """Propose one input at a time. Each new receipt belongs to this path alone."""

    def __init__(self, schema, public, prior, arm, seed):
        check(arm in ("R", "U", "L", "B", "A"), "unknown policy")
        self.domain = Domain(schema)
        self.arm = arm
        self.seed = seed
        self.past = list(public) + list(prior)
        self.original = len(self.past)
        self.old = list(prior) + list(public)
        self.used = {self.domain.rank(x) for x in self.past}
        self.outputs = []
        self.pending = None
        self.step = 0
        self.shape = [features(self.domain, x) for x in self.past] if arm in ("A", "B") else []
        self.covered = set().union(*self.shape)

    def warm(self, readings):
        check(len(readings) == self.original and not self.step and not self.outputs, "wrong prefix")
        self.outputs = list(readings)

    def ask(self):
        check(not self.pending and len(self.outputs) == len(self.past), "missing receipt")
        r = Random(f"{self.seed}/{self.step}")
        if self.arm == "R":
            if not self.old:
                return None
            q = Request(self.old[self.step % len(self.old)], "repeat")
        elif len(self.used) == self.domain.size:
            return None
        elif self.arm == "U":
            q = Request(self.domain.unused(r, self.used), "uniform")
        elif self.arm == "L":
            q = self.simple(r)
        else:
            q = self.explore(r)
        check(self.arm == "R" or self.domain.rank(q.x) not in self.used, "not fresh")
        self.pending = q
        return q

    def observe(self, question, reading):
        check(self.pending is not None and self.pending is question, "wrong response")
        x = question.x
        self.used.add(self.domain.rank(x))
        self.past.append(x)
        self.outputs.append(reading)
        if self.arm in ("A", "B"):
            v = features(self.domain, x)
            self.covered.update(v)
            self.shape.append(v)
        self.pending = None
        self.step += 1

    def simple(self, r):
        for _ in range(24):
            x = self.domain.draw(r)
            if self.domain.rank(x) not in self.used:
                return Request(x, "independent")
        return Request(self.domain.unused(r, self.used), "fallback")

    def contrast(self):
        pairs = []
        for i, a in enumerate(self.outputs):
            if "value" not in a:
                continue
            for j, b in enumerate(self.outputs[:i]):
                if "value" not in b:
                    continue
                gain = delta(a["value"], b["value"])
                if not gain:
                    continue
                distance = len(self.shape[i] ^ self.shape[j])
                # Prefer different behavior on otherwise similar structures.
                pairs.append((gain * 1024 // (1 + distance), i, j))
        return sorted(pairs, reverse=True)[:4]

    def explore(self, r):
        pairs = self.contrast() if self.arm == "A" else []
        d = self.domain
        fresh = {}
        # Identical streams in the first twelve proposals for both arms given identical history.
        for i in range(16):
            if i < 4:
                q = Request(edge(d, r), "edge")
            elif i < 6 or not self.past:
                q = Request(d.draw(r), "independent")
            elif i < 12:
                j = r.randrange(len(self.past))
                q = Request(change(d, self.past[j], r), "mutate", (j,))
            else:
                if pairs:
                    _, j, k = pairs[(i - 12) % len(pairs)]
                    if r.randrange(2):
                        j, k = k, j
                else:
                    j = r.randrange(len(self.past))
                    k = r.randrange(len(self.past))
                q = Request(
                    between(d, self.past[j], self.past[k], r),
                    "contrast" if pairs else "mix",
                    (j, k),
                )
            rank = d.rank(q.x)
            if rank not in self.used:
                fresh.setdefault(rank, q)
        if not fresh:
            return Request(d.unused(r, self.used), "fallback")

        def score(q):
            v = features(d, q.x)
            # Normalize by size: a 60-character string should not win just because it is long.
            unseen = len(v - self.covered) * 100 // max(1, len(v))
            diverse = min((100 * len(v ^ w) // max(1, len(v | w)) for w in self.shape), default=100)
            gain = 60 if q.why == "contrast" and self.step % 2 == 1 else 0
            return unseen + diverse + gain

        return max(fresh.values(), key=score)
