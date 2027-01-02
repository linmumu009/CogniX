"""Explain invalid value-reader inputs using only the public schema."""
from __future__ import annotations

import json
from pathlib import Path

_SCHEMAS = json.loads(Path(__file__).with_name("schema.json").read_bytes())


def _check(path, value, rule):
    if rule["type"] == "integer":
        low, high = rule["minimum"], rule["maximum"]
        # JSON Schema integer includes 1.0, but not true.
        if not ((type(value) is int or type(value) is float and value.is_integer())
                and low <= value <= high):
            return f"{path} must be an integer from {low} to {high} inclusive."
    elif rule["type"] == "array":
        low, high = rule["minItems"], rule["maxItems"]
        if type(value) is not list or not low <= len(value) <= high:
            return f"{path} must be an array with {low} to {high} items."
        for i, item in enumerate(value):
            issue = _check(f"{path}[{i}]", item, rule["items"])
            if issue:
                return issue
    else:
        raise ValueError("unsupported input rule")
    return None


def validate(task: str, x: object) -> str | None:
    """Report the first error without modifying or guessing a parameter."""
    if type(task) is not str or task not in _SCHEMAS:
        return "Unknown task. Use v1 through v6."
    schema = _SCHEMAS[task]
    field, = schema["required"]
    if type(x) is not dict or x.keys() != {field}:
        return f"Input must be an object with exactly one required field '{field}' and no other fields."
    return _check(field, x[field], schema["properties"][field])
