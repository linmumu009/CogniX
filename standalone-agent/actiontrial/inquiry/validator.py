"""Diagnostics for the public, single-field tool contracts. No candidate access."""
from __future__ import annotations

import json
from pathlib import Path
import re


_SCHEMAS = json.loads(Path(__file__).with_name("schema.json").read_bytes())


def _problem(path, value, rule):
    kind = rule["type"]
    if kind == "number":
        lo, hi = rule["minimum"], rule["maximum"]
        if type(value) not in (int, float) or not lo <= value <= hi:
            return f"{path} must be a finite number from {lo} to {hi} inclusive. Fractions are allowed."
    elif kind == "array":
        limit = rule["maxItems"]
        if type(value) is not list or len(value) > limit:
            return f"{path} must be an array of at most {limit} strings."
        for index, item in enumerate(value):
            issue = _problem(f"{path}[{index}]", item, rule["items"])
            if issue:
                return issue
    elif kind == "string" and "pattern" in rule:
        if type(value) is not str or not re.fullmatch(rule["pattern"], value):
            return f"{path} must be a string of 3, 4, 6 or 8 ASCII hex digits with an optional leading #."
    elif kind == "string":
        limit = rule["maxLength"]
        if type(value) is not str or len(value) > limit:
            unit = "code point" if limit == 1 else "code points"
            return f"{path} must be a string of at most {limit} Unicode {unit}."
    else:
        raise ValueError("unsupported input rule")
    return None


def validate(task: str, x: object) -> str | None:
    """Return the first public input issue. Never coerce or repair a proposal."""
    if type(task) is not str or task not in _SCHEMAS:
        return "Unknown inquiry task. Use b1 through b6."
    schema = _SCHEMAS[task]
    field, = schema["required"]
    if type(x) is not dict or x.keys() != {field}:
        return f"Input must be an object with exactly one required field '{field}' and no other fields."
    return _problem(field, x[field], schema["properties"][field])
