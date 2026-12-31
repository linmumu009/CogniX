"""Rank source from the current request alone. No task key, expected edits, or test imports."""
from __future__ import annotations
from collections import Counter
from functools import lru_cache
from math import log
from pathlib import PurePosixPath
import re

from comparison.wire import encode
from .runtime import deps


def words(s):
    pairs = re.findall("[a-zA-Z][a-zA-Z0-9_]*", s)
    more = [w for v in pairs for w in re.findall("[A-Z]?[a-z]+|[A-Z]+(?=[A-Z]|$)", v) if w != v]
    return [
        w.lower()
        for w in pairs + more
        if len(w) > 1
        and w.lower()
        not in {
            "the",
            "of",
            "on",
            "in",
            "or",
            "to",
            "by",
            "at",
            "with",
            "and",
            "is",
            "for",
            "be",
            "as",
            "it",
            "an",
            "if",
            "from",
            "should",
            "must",
            "when",
            "this",
            "return",
        }
    ]


@lru_cache(maxsize=2500)
def terms(name, code):
    path = PurePosixPath(name)
    return (
        path.stem.lower().strip("_"),
        set(words(path.stem)),
        Counter(words(code)),
        deps(name, code),
    )


class Index:
    def __init__(self, files, request):
        self.files = files
        self.names = list(files)
        self.query = Counter(words(request))
        self.terms = {n: terms(n, c) for n, c in files.items()}
        hits = Counter(
            t for _, _, counts, _ in self.terms.values() for t in counts if t in self.query
        )
        self.weights = {
            k: log(1 + len(files) / (1 + v)) * min(3, self.query[k]) ** 0.5 for k, v in hits.items()
        }
        functions = {t.lower() for t in re.findall(r"\b(\w+)\s*\(", request)}
        scores = {}
        for n, (stem, parts, counts, _) in self.terms.items():
            score = sum(
                w * (min(counts[t], 5) / 5 + (2 if t in parts else 0))
                for t, w in self.weights.items()
            )
            scores[n] = (
                score
                + (45 if stem in functions else 0)
                + (48 if stem in self.query else 0)
                + sum(46 for t in self.query if len(stem) >= 5 and t.endswith(stem) and t != stem)
            )
        bonuses = Counter()
        for n in sorted(scores, key=lambda k: -scores[k])[:4]:
            _, _, _, targets = self.terms[n]
            for dest in targets:
                if dest in self.terms:
                    stem = self.terms[dest][0]
                    bonuses[dest] += min(scores[n], 50) * (0.35 if len(targets) < 5 else 0.03)
                    if stem == self.terms[n][0]:
                        bonuses[dest] += 18
        self.order = sorted(scores, key=lambda k: (-scores[k] - bonuses[k], k))

    def number(self, name):
        return self.names.index(name) + 1

    def label(self, n):
        return f"{self.number(n)} {n} ({len(self.files[n].splitlines())} lines)"

    def search(self, term, start=1):
        match = term.casefold()
        result = []
        for n in self.order:
            rows = self.files[n].splitlines()
            hits = [i + 1 for i, s in enumerate(rows) if match in s.casefold()]
            if not term or match in n.casefold() or hits:
                label = self.label(n)
                if term and hits:
                    label += (
                        " " + ",".join(map(str, hits[:10])) + " " + rows[hits[0] - 1].strip()[:136]
                    )
                result.append(label)
        shown = result[start - 1 : start - 1 + 26]
        return "\n".join([f"{len(result)} matching files, page starts at {start}", *shown])

    def section(self, n, limit, start=None, query=""):
        rows = [f"{i}|{s}" for i, s in enumerate(self.files[n].splitlines(), 1)]
        sizes = [len(encode(s).encode()) for s in rows]
        if start is not None:
            a = min(len(rows), start - 1)
        elif not rows or sum(sizes) <= limit:
            a = 0
        else:
            # Locate a window with dense matches. Prefer actual code over doc comments.
            scores = []
            for row in rows:
                line = row.split("|", 1)[1].strip()
                w = sum(self.weights.get(t, 0) for t in set(words(line)))
                if line.startswith(("//", "*", "/*")):
                    w *= 0.18
                if query and query.casefold() in line.casefold():
                    w += 200
                scores.append(w)
            focus = max(range(len(rows)), key=lambda i: sum(scores[max(0, i - 6) : i + 7]))
            a = focus
            left = limit * 0.42
            while a and sizes[a - 1] <= left:
                left -= sizes[a - 1]
                a -= 1
        b = a
        while b < len(rows) and sizes[b] <= limit:
            limit -= sizes[b]
            b += 1
        if start is None:
            while a and sizes[a - 1] <= limit:
                a -= 1
                limit -= sizes[a]
        block = [self.label(n)]
        if a:
            block.append(f"[1..{a} omitted]")
        block.extend(rows[a:b])
        if b < len(rows):
            block.append(f"[read from {b+1} for more]")
        return "\n".join(block)

    def view(self, ids=(), start=None, query=""):
        names = [self.names[i - 1] for i in ids] if ids else self.order[:3]
        lengths = [
            len(encode(self.files[n]).encode()) + 7 * len(self.files[n].splitlines()) for n in names
        ]
        budget = 7200
        limits = [0] * len(names)
        for j, i in enumerate(sorted(range(len(names)), key=lambda x: lengths[x])):
            limit = budget // (len(names) - j)
            if not ids and i and lengths[0] > 4200:
                limit = min(limit, 1450)
            limits[i] = min(limit, lengths[i] + 100)
            budget -= limits[i]
        if names:
            limits[0] += budget
        blocks = [self.section(n, k, start, query) for n, k in zip(names, limits, strict=True)]
        if not ids:
            blocks.append(
                "Other matches\n" + "\n".join(self.label(n) for n in self.order[len(names) : 10])
            )
        return "\n".join(blocks)
