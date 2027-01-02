"""Check only the public single-string input shape; no implicit coercion."""

import json
from pathlib import Path

_SCHEMAS = json.loads(Path(__file__).with_name("schema.json").read_bytes())


def validate(task: str, x: object) -> str | None:
    if type(task) is not str or task not in _SCHEMAS:
        return "Unknown text task. Use t1 through t6."
    schema = _SCHEMAS[task]
    field, = schema["required"]
    if type(x) is not dict or x.keys() != {field}:
        return f"Use an object with exactly one field: {field}."
    limit = schema["properties"][field]["maxLength"]
    if type(x[field]) is not str or len(x[field]) > limit:
        return f"{field} must be a string of at most {limit} Unicode code points."
    return None
