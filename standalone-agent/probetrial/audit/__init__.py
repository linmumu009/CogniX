"""Independent public-domain checks. No task, reader or candidate is loaded on import."""
from hashlib import sha256
import json

CAP = 10**9


def check(condition, message):
    if not condition:
        raise ValueError(message)


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                      allow_nan=False).encode("utf8")


def digest(value):
    return sha256(encode(value)).hexdigest()


def read(path):
    def unique(pairs):
        obj = dict(pairs)
        check(len(obj) == len(pairs), "duplicate JSON key")
        return obj
    return json.loads(path.read_text("utf-8-sig"), object_pairs_hook=unique)


def schema(rule, depth=0):
    """Return a membership predicate, capped cardinality and worst-case expansion estimate."""
    check(type(rule) is dict and depth <= 8, "invalid or excessively deep schema")
    kind = rule.get("type")

    def fields(*names):
        check(rule.keys() == {"type", *names}, "unexpected schema fields")

    def bounds(lo, hi, start, end):
        a, b = rule[lo], rule[hi]
        check(type(a) is type(b) is int and start <= a <= b <= end, "invalid bounds")
        return a, b

    if "enum" in rule:
        options = rule["enum"]
        check(rule.keys() == {"enum"} and type(options) is list and options and
              all(type(x) is str or (type(x) is int and abs(x) <= 2**53 - 1) for x in options)
              and len(options) == len(set(options)), "invalid enum")
        choices = set(options)
        return (lambda x: type(x) in (int, str) and x in choices,
                min(CAP, len(choices)), 1 + max(len(str(v)) for v in choices))
    if kind == "boolean":
        fields()
        return lambda x: type(x) is bool, 2, 1
    if kind == "integer":
        fields("minimum", "maximum")
        lo, hi = bounds("minimum", "maximum", -10**8, 10**8)
        return lambda x: type(x) is int and lo <= x <= hi, hi - lo + 1, 1
    if kind == "string":
        fields("minLength", "maxLength", "alphabet")
        lo, hi = bounds("minLength", "maxLength", 0, 64)
        alphabet = rule["alphabet"]
        check(type(alphabet) is str and len(set(alphabet)) == len(alphabet) >= 2, "bad alphabet")
        letters = set(alphabet)
        valid = lambda x: type(x) is str and lo <= len(x) <= hi and set(x) <= letters
        base, weight = len(letters), 1 + hi
    elif kind == "array":
        fields("minItems", "maxItems", "items")
        lo, hi = bounds("minItems", "maxItems", 0, 16)
        item, base, cost = schema(rule["items"], depth + 1)
        valid = lambda x: type(x) is list and lo <= len(x) <= hi and all(item(v) for v in x)
        weight = 1 + hi * cost
    elif kind == "object":
        fields("properties")
        check(type(rule["properties"]) is dict, "invalid properties")
        parts = {k: schema(v, depth + 1) for k, v in rule["properties"].items()}
        valid = lambda x: (type(x) is dict and x.keys() == parts.keys()
                           and all(test(x[k]) for k, (test, _, _) in parts.items()))
        n = 1
        for _, size, _ in parts.values():
            n = min(CAP, n * size)
        return valid, n, 1 + sum(len(k) + cost for k, (_, _, cost) in parts.items())
    else:
        raise ValueError("unsupported schema")
    return valid, min(CAP, sum(base**i for i in range(lo, hi + 1))), weight


def validate(tasks, extra=None):
    """No expected value is inferred from a reader. All three lists must be disjoint per task."""
    check(type(tasks) is dict and tasks, "missing tasks")
    if extra is not None:
        check(type(extra) is dict and extra.keys() == tasks.keys(), "independent test inventory")
    report = {}
    for key, p in tasks.items():
        check(type(p["contract"]) is str and p["contract"].strip(), f"{key} contract")
        valid, size, weight = schema(p["schema"])
        check(weight <= 65536, f"{key} review worst-case size")
        seen = set()
        entry = dict(domain_capped=size)
        for group in ("public", "prior", "extra"):
            if group == "extra" and extra is None:
                break
            values = extra[key] if group == "extra" else p[group]
            check(type(values) is list and len(values) >= (6 if group == "extra" else 3),
                  f"{key} {group} count")
            entry[group] = len(values)
            for i, row in enumerate(values):
                label = f"{key} {group}[{i}]"
                if group == "extra":
                    check(type(row) is dict and row.keys() == {"x", "want", "note"} and
                          type(row["note"]) is str and row["note"].strip(), label + " fields")
                    encode(row["want"])
                    row = row["x"]
                check(valid(row), label + " outside schema")
                identity = encode(row)
                check(identity not in seen, label + " duplicate input")
                seen.add(identity)
        check(size >= len(p["public"]) + len(p["prior"]) + 6, f"{key} insufficient distinct inputs")
        report[key] = entry
    return report
