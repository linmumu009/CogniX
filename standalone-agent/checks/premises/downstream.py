"""A separate, precommitted population of caller invocations. Never imported in a policy."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache

from checks.engineering.ledger import check
from checks.green_review.compatibility import publish_or_check
from decision_agent.model import parse_json
from discovery.record import digest, encode
from premise_agent.bench import batch, compare, legal_result, MODULE
from premise_agent.domain import accepts
from .tasks import HERE, PORTS, PAIRS, build, ARG, KEY, PAD, VAR
from .pairs import controlled

FILE = HERE / "qualification.json"
SIZE = 96


class Draw:
    """Counter-based choice, identical across Python versions."""

    def __init__(self, k):
        self.key = k
        self.cursor = 0

    def __call__(self, values):
        self.cursor += 1
        return values[int(digest(["consumer-v1", self.key, self.cursor]), 16) % len(values)]

    def many(self, values, limit=5):
        return [self(values) for _ in range(self(range(limit + 1)))]


def stream(key):
    d = Draw(key)
    coin = [True, False]
    names = ["first", "a", "A", "后", "net", "run"]
    numbers = range(10)
    digits = range(5)
    scalar = [False, True, None, 0, -1, 5, "", "one", "中文", "x"]
    pad = PAD["enum"]
    var = VAR["enum"]
    lines = [
        "w x y z",
        "x  yy zzz",
        "  more words ",
        "\r\n",
        "a\r\nb\n",
        "",
        "one",
        "x y\nz",
        "a\n\nb",
        "  a\tb",
        "12 34 56 78",
        "a \n \n",
        "w\ry",
        "double   spaces are here",
        "three\nend\n",
    ]
    while True:
        if key == "group":
            yield dict(registered=d.many(names), visible=d.many(names))
        elif key == "origin":
            yield {
                **dict(paired=d(coin), negative=d(coin), value=d(var)),
                **({"preset": d(var)} if d(coin) else {}),
            }
        elif key == "term":
            yield dict(
                name=d(names), aliases=d.many(names, 3), args=d.many(ARG["enum"], 3), flags=d(coin)
            )
        elif key == "xml":
            yield {
                "changes": [
                    {
                        "value": "".join(d.many(["A", "&", "<", ">", '"', "&amp;", "'", "b"], 4)),
                        "mark": mark,
                    }
                    for mark in d.many(["+", "-", "="])
                ]
            }
        elif key == "radius":
            yield dict(left=d(numbers), right=d(numbers))
        elif key == "headers":
            yield {
                s: {"path": d(names), "header": d(["", "tag", "2026", "x", "a", "b", "x\t1"])}
                for s in ("before", "after")
            }
        elif key == "attach":
            yield dict(
                text=d(lines),
                note=d(["# one", "#a\n#b", "\n", "\n\n", "#x\n \n#y", "", "#  ", "#\n\n#"]),
                indent=d(pad),
            )
        elif key == "anchor":
            yield dict(
                prefix=d(["p", "P", "t", "x"]),
                used=d.many(["p1", "p2", "p3", "t1", "t2", "P2", "x", "z1"], 6),
            )
        elif key == "reviver":
            yield dict(values=d.many(scalar, 7), skip=d(scalar))
        elif key == "cursor":
            yield dict(values=d.many(digits, 6), at=d(range(16)), inclusive=d(coin))
        elif key == "insert":
            yield dict(items=d.many(scalar), at=d(range(-1, 8)), put=d(scalar), insert=d(coin))
        elif key == "lookup":
            yield dict(
                doc={
                    k: {q: d(scalar) for q in KEY["enum"] if d(coin)}
                    for k in ["cfg", "ui"]
                    if d(coin)
                },
                section=d(["ui", "cfg"]),
                key=d(KEY["enum"]),
                fallback=d(scalar),
            )
        elif key == "wrap":
            yield dict(text=d(lines), width=d(range(1, 21)), min=d(range(1, 13)))
        elif key == "split":
            yield dict(
                text="".join(d.many(["a", "\r\n", " ", "b\n", "\n", "\t", "x", "\r"], 8)),
                strip=d(coin),
                separate=d(coin),
            )
        elif key == "fold":
            yield dict(text=d(lines), width=d(range(3, 19)), offset=d(range(13)), indent=d(pad))
        elif key == "strip":
            yield dict(
                text="".join(
                    d.many(
                        ['"x//y"', "//", "/*", "*/", "\n", "\r\n", '"', "x", "  ", "\\", '"/*"'], 7
                    )
                ),
                pad=d(coin),
            )
        else:
            raise KeyError(key)


@lru_cache(None)
def inputs(k):
    t = PORTS[k]
    seen = set(map(encode, t.inputs))
    ys = []
    for i, z in enumerate(stream(k)):
        check(i < 12000, "insufficient downstream support")
        check(accepts(t.spec, z), "illegal caller " + k)
        if encode(z) in seen:
            continue
        ys.append(z)
        seen.add(encode(z))
        if len(ys) == SIZE:
            return ys


def qualify(k, engine=None):
    if engine:
        engine.key = k
    t = PORTS[k]
    points = inputs(k)
    refs = batch(build(t.package, t.legacy), points, engine, "qualification.vendor")
    check(all(map(legal_result, refs)), "non-returning reference " + k)
    entry = {"population": digest(points), "reference": digest(refs)}
    if k in PAIRS:
        for role, bad in [("left", False), ("right", True)]:
            code = controlled(k, bad)
            out = batch({MODULE: code}, points, engine, "qualification.pair")
            diffs = [compare(a, b) for a, b in zip(refs, out, strict=True)]
            check(
                "unknown" not in diffs and ("different" in diffs) == bad,
                "unqualified " + k + "/" + role,
            )
            entry[role] = {
                "code": digest(code),
                "outputs": digest(out),
                "different": diffs.count("different"),
            }
    return entry


def collect(engine=None):
    if engine:
        return {k: qualify(k, engine) for k in PORTS}
    with ThreadPoolExecutor(4) as pool:
        return dict(zip(PORTS, pool.map(qualify, PORTS), strict=True))


def qualification():
    return parse_json(FILE.read_text("utf8"))


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    publish_or_check(FILE, collect(), p.parse_args().create)
