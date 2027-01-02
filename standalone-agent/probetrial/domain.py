"""A finite JSON domain. Rank/unrank permits uniform sampling even for long arrays."""
from bisect import bisect_right
from itertools import accumulate
from math import prod
from discovery.record import encode


def check(test, message):
    if not test:
        raise ValueError(message)


class Domain:
    """Integer, enum, boolean, text, list or fixed dictionary. No task semantics."""

    def __init__(self, schema, depth=0):
        check(depth <= 8 and type(schema) is dict, "domain complexity")
        if "enum" in schema:
            self.kind = "enum"
            self.values = tuple(schema["enum"])
            check(
                set(schema) == {"enum"} and all(type(v) in (int, str, bool) for v in self.values),
                "invalid choices",
            )
            self.mapping = {encode(v): i for i, v in enumerate(self.values)}
            check(len(self.mapping) == len(self.values), "duplicate choice")
            self.size = len(self.values)
        elif schema.get("type") == "boolean":
            check(set(schema) == {"type"}, "boolean scope")
            self.kind = "boolean"
            self.size = 2
        elif schema.get("type") == "integer":
            check(set(schema) == {"type", "minimum", "maximum"}, "integer scope")
            self.kind = "integer"
            self.low, self.high = schema["minimum"], schema["maximum"]
            check(
                all(type(i) is int and abs(i) <= 2**53 - 1 for i in (self.low, self.high)),
                "unsafe integer",
            )
            self.size = self.high - self.low + 1
        elif schema.get("type") in ("string", "array"):
            self.kind = schema["type"]
            text = self.kind == "string"
            lo, hi, of = (
                ("minLength", "maxLength", "alphabet")
                if text
                else ("minItems", "maxItems", "items")
            )
            check(set(schema) == {"type", lo, hi, of}, "sequence scope")
            self.low, self.high = schema[lo], schema[hi]
            check(
                type(self.low) is type(self.high) is int and 0 <= self.low <= self.high <= 128,
                "length",
            )
            if text:
                alphabet = schema[of]
                check(
                    type(alphabet) is str and all(not 0xD800 <= ord(c) <= 0xDFFF for c in alphabet),
                    "invalid alphabet",
                )
                self.item = Domain({"enum": list(alphabet)}, depth + 1)
            else:
                self.item = Domain(schema[of], depth + 1)
            check(self.high * self.item.size.bit_length() <= 131072, "domain is too large")
            self.ends = list(
                accumulate(self.item.size**n for n in range(self.low, self.high + 1))
            )
            self.size = self.ends[-1]
        elif schema.get("type") == "object":
            self.kind = "object"
            check(
                set(schema) == {"type", "properties"} and type(schema["properties"]) is dict,
                "fixed object required",
            )
            self.parts = {k: Domain(v, depth + 1) for k, v in sorted(schema["properties"].items())}
            self.size = prod(v.size for v in self.parts.values())
        else:
            raise ValueError("unknown schema")
        check(0 < self.size and self.size.bit_length() <= 131072, "infeasible domain")

    def sequence(self, values):
        return "".join(values) if self.kind == "string" else list(values)

    def rank(self, x):
        if self.kind == "integer":
            check(type(x) is int and self.low <= x <= self.high, "integer outside domain")
            return x - self.low
        if self.kind == "boolean":
            check(type(x) is bool, "not boolean")
            return int(x)
        if self.kind == "enum":
            k = encode(x)
            check(k in self.mapping, "value outside enum")
            return self.mapping[k]
        if self.kind == "object":
            check(type(x) is dict and x.keys() == self.parts.keys(), "wrong fields")
            index = 0
            for k, d in self.parts.items():
                index = index * d.size + d.rank(x[k])
            return index
        check(
            type(x) is (str if self.kind == "string" else list) and self.low <= len(x) <= self.high,
            "wrong sequence",
        )
        index = 0
        for v in x:
            index = index * self.item.size + self.item.rank(v)
        return index + (self.ends[len(x) - self.low - 1] if len(x) > self.low else 0)

    def at(self, i):
        check(type(i) is int and 0 <= i < self.size, "invalid position")
        if self.kind == "enum":
            return self.values[i]
        if self.kind == "integer":
            return self.low + i
        if self.kind == "boolean":
            return bool(i)
        if self.kind == "object":
            values = {}
            for k, d in reversed(self.parts.items()):
                i, inner = divmod(i, d.size)
                values[k] = d.at(inner)
            return {k: values[k] for k in self.parts}
        offset = bisect_right(self.ends, i)
        if offset:
            i -= self.ends[offset - 1]
        data = []
        for _ in range(offset + self.low):
            i, inner = divmod(i, self.item.size)
            data.append(self.item.at(inner))
        return self.sequence(reversed(data))

    def unused(self, rng, excluded):
        check(len(excluded) < self.size, "exhausted")
        n = rng.randrange(self.size - len(excluded))
        for i in sorted(excluded):
            if i > n:
                break
            n += 1
        return self.at(n)

    def draw(self, rng):
        if self.kind == "object":
            return {k: d.draw(rng) for k, d in self.parts.items()}
        if self.kind in ("array", "string"):
            n = rng.randint(self.low, self.high)
            return self.sequence(self.item.draw(rng) for _ in range(n))
        return self.at(rng.randrange(self.size))
