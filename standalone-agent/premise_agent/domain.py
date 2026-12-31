"""A small, closed subset of JSON Schema. A legal probe need not be an obligation."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from typing import Any

from discovery.record import digest, encode


def accepts(spec: dict, x: Any) -> bool:
    if "enum" in spec:
        return encode(x) in {encode(v) for v in spec["enum"]}
    if "anyOf" in spec:
        return any(accepts(s, x) for s in spec["anyOf"])
    t = spec["type"]
    if t == "boolean":
        return type(x) is bool
    if t == "integer":
        return type(x) is int and spec["minimum"] <= x <= spec["maximum"]
    if t == "string":
        return (
            isinstance(x, str)
            and spec.get("minLength", 0) <= len(x) <= spec["maxLength"]
            and not any(0xD800 <= ord(c) <= 0xDFFF for c in x)
        )
    if t == "object":
        fields = spec["properties"]
        return (
            isinstance(x, dict)
            and fields.keys() >= x.keys() >= set(spec["required"])
            and all(accepts(fields[k], y) for k, y in x.items())
        )
    if t == "array":
        return (
            isinstance(x, list)
            and spec.get("minItems", 0) <= len(x) <= spec["maxItems"]
            and all(accepts(spec["items"], y) for y in x)
        )
    raise ValueError("unknown input type")


@dataclass(frozen=True)
class Job:
    request: str
    spec: dict
    calls: list[dict]  # only observed inputs and their corresponding outputs
    legacy: str  # visible call site
    authority: str  # commitment to immutable producer + projection + scope

    def points(self):
        return [r["input"] for r in self.calls]

    def binding(self):
        return digest([self.request, self.spec, self.calls, self.legacy, self.authority])

    def __post_init__(self):
        if (
            len(self.calls) < 2
            or not self.authority
            or any(
                set(r) != {"input", "output"} or not accepts(self.spec, r["input"])
                for r in self.calls
            )
            or len(set(map(encode, self.points()))) != len(self.calls)
        ):
            raise ValueError("ambiguous public witnesses")


def children(v):
    if isinstance(v, dict):
        return sorted(v.items())
    if isinstance(v, list):
        return list(enumerate(v))
    return []


def walk(v, path=()):
    yield path, v
    for k, y in children(v):
        yield from walk(y, path + (k,))


def path_text(path):
    return "/" + "/".join(str(k).replace("~", "~0").replace("/", "~1") for k in path)


def edit(v, path, new=None, *, drop=False):
    """Single intervention. Never mutate the caller's record."""
    if not path:
        if drop:
            raise ValueError("cannot remove root")
        return deepcopy(new)
    out = target = deepcopy(v)
    for part in path[:-1]:
        target = target[part]
    if drop:
        del target[path[-1]]
    else:
        target[path[-1]] = deepcopy(new)
    return out


def changes(x, y, prefix=()):
    """Disjoint structural edits. A list with different length is one replacement."""
    if encode(x) == encode(y):
        return []
    if isinstance(x, dict) and isinstance(y, dict):
        return [
            op
            for k in sorted(x.keys() | y.keys())
            for op in (changes(x[k], y[k], prefix + (k,)) if k in x and k in y else [prefix + (k,)])
        ]
    if isinstance(x, list) and isinstance(y, list) and len(x) == len(y):
        return [
            op
            for k, (a, b) in enumerate(zip(x, y, strict=True))
            for op in changes(a, b, prefix + (k,))
        ]
    return [prefix]


def restore_one(x, y, path):
    """Roll one edit back from challenge y towards control x."""
    if not path:
        return x
    source = x
    for k in path[:-1]:
        source = source[k]
    if isinstance(source, dict) and path[-1] not in source:
        return edit(y, path, drop=True)
    return edit(y, path, source[path[-1]])


def shortlist(spec, v):
    """Generic boundary values and ordinary structural faults. No ticket vocabulary."""
    if "enum" in spec:
        return spec["enum"]
    if "anyOf" in spec:
        return [y for s in spec["anyOf"] for y in shortlist(s, v if accepts(s, v) else None)]
    t = spec["type"]
    if t == "boolean":
        return [False, True]
    if t == "integer":
        return [spec["minimum"], spec["maximum"], 0, 1] + ([] if type(v) != int else [v - 1, v + 1])
    if t == "string":
        n = spec["maxLength"]
        vs = ["", "x", " ", "\n", "0", "a" * n]
        if isinstance(v, str):
            vs += [v.strip(), v[:1], v + v, v[:-1], v + " ", v + "\n", v[::-1], v[:1] + v]
        return vs
    if t == "array":
        a = shortlist(spec["items"], None)[0]
        vs = [[], [a], [a] * spec["maxItems"]]
        if isinstance(v, list) and v:
            vs += [v[:1], v[1:], v[:-1], v[::-1], v + [v[0]], v + v]
        return vs
    if t == "object":
        return [
            {
                k: shortlist(s, None)[0]
                for k, s in sorted(spec["properties"].items())
                if k in spec["required"]
            }
        ]
    raise ValueError(t)


def mutations(spec, root):
    """Return single-site counterfactuals, including deletion of optional components."""

    def visit(s, v, p):
        if "anyOf" in s:
            for sub in s["anyOf"]:
                if accepts(sub, v):
                    yield from visit(sub, v, p)
        if s.get("type") == "object":
            for k, sub in sorted(s["properties"].items()):
                if k in v:
                    if k not in s["required"]:
                        yield "drop", p + (k,), edit(root, p + (k,), drop=True)
                    yield from visit(sub, v[k], p + (k,))
                else:
                    for z in shortlist(sub, None):
                        if accepts(sub, z):
                            yield "add", p + (k,), edit(root, p + (k,), z)
        if s.get("type") == "array":
            for k, y in enumerate(v):
                yield from visit(s["items"], y, p + (k,))
                if len(v) > s.get("minItems", 0):
                    yield "drop", p + (k,), edit(root, p + (k,), drop=True)
        if p:
            seen = {encode(v)}
            for z in shortlist(s, v):
                if encode(z) not in seen and accepts(s, z):
                    seen.add(encode(z))
                    yield "boundary", p, edit(root, p, z)

    yield from visit(spec, root, ())
