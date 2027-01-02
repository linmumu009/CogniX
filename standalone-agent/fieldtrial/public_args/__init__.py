"""Validate the six public input contracts without consulting a runner or dataset."""

from math import isfinite

__all__ = ["validate"]

_FIELDS = {
    "b1": ("value", "options"),
    "b2": ("args",),
    "b3": ("value", "long"),
    "b4": ("value",),
    "b5": ("value",),
    "b6": ("bytes",),
}


def _number(v):
    # JS numeric inputs must remain finite when converted to a double.
    try:
        return type(v) in (int, float) and isfinite(v)
    except OverflowError:
        return False


def _integer(v):
    return type(v) is int or (type(v) is float and v.is_integer())


def _json(v):
    # JSON subtrees do not acquire argument-depth or top-level text restrictions.
    stack = [v]
    while stack:
        item = stack.pop()
        if type(item) is list:
            stack.extend(item)
        elif type(item) is dict:
            if any(type(k) is not str for k in item):
                return False
            stack.extend(item.values())
        elif item is not None and type(item) not in (bool, str, int) and not _number(item):
            return False
    return True


def _options(o):
    if type(o) is not dict:
        return "options"
    if o.keys() - {"decimalPlaces", "fixedDecimals", "unit", "thousandsSeparator", "unitSeparator"}:
        return "option_fields"
    places = o.get("decimalPlaces", 0)
    if not _integer(places) or not 0 <= places <= 8:
        return "decimalPlaces"
    if type(o.get("fixedDecimals", False)) is not bool:
        return "fixedDecimals"
    unit = o.get("unit", "B")
    if type(unit) is not str or not unit.isascii() or unit.upper() not in ("B", "KB", "MB", "GB", "TB", "PB"):
        return "unit"
    if o.get("thousandsSeparator", "") not in ("", " ", ",", "_"):
        return "thousandsSeparator"
    if o.get("unitSeparator", "") not in ("", " "):
        return "unitSeparator"
    return None


def _args(items, depth=0):
    if type(items) is not list:
        return "args"
    if depth > 6:
        return "depth"
    for item in items:
        if type(item) is list:
            if error := _args(item, depth + 1):
                return error
        elif type(item) is dict:
            if "" in item:
                return "class_name"
            if not _json(item):
                return "json"
        elif item is not None and type(item) not in (bool, str) and not _number(item):
            return "argument"
    return None


def validate(task: str, x: object) -> str | None:
    """Return None or the first stable error code for a decoded JSON argument."""
    if type(task) is not str or task not in _FIELDS:
        return "task"
    if type(x) is not dict:
        return "object"
    fields = _FIELDS[task]
    if fields[0] not in x or x.keys() - set(fields):
        return "fields"
    v = x[fields[0]]
    if task == "b1":
        if not _number(v) or abs(v) > 10**12:
            return "value"
        return _options(x.get("options", {}))
    if task == "b2":
        return _args(v)
    if task == "b3":
        if not _integer(v) or abs(v) > 10**10:
            return "value"
        return None if type(x.get("long", False)) is bool else "long"
    if task == "b6":
        return None if _number(v) and abs(v) <= 10**8 else "bytes"
    if type(v) is str and len(v.encode("utf-16-le", "surrogatepass")) > 200:
        return "text_length"
    if type(v) in (int, float) and not _number(v):
        return "value"
    return None if _json(v) else "json"
