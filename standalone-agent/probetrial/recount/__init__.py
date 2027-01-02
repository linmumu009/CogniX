"""Independent, in-memory validation and recount of the probe ledger."""

import json

__all__ = ["audit"]

_ARMS = "RULBA"
_SLOTS = 6


def _check(ok, where):
    if not ok:
        raise ValueError(where)


def _fields(obj, fields, where):
    _check(type(obj) is dict, where)
    for key in fields.split():
        _check(key in obj, f"{where}.{key} missing")


def _sequence(xs, where, size=None):
    _check(type(xs) is list and (size is None or len(xs) == size), where)
    return xs


def _time(t, where):
    _check(type(t) is int and t >= 0, where)
    return t


def _json(value, where):
    # json.dumps alone would silently coerce tuples and non-string object keys.
    def validate(v):
        if type(v) is dict:
            for key, child in v.items():
                _check(type(key) is str, where)
                validate(child)
        elif type(v) is list:
            for child in v:
                validate(child)
        else:
            _check(v is None or type(v) in (int, float, str, bool), where)

    try:
        validate(value)
        return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)
    except (ValueError, TypeError, RecursionError) as exc:
        raise ValueError(f"{where} invalid JSON") from exc


def _observation(entry, where):
    _check(type(entry) is dict and (("value" in entry) != ("error" in entry)), where)
    if "value" in entry:
        return _json(entry["value"], where)
    _json(entry["error"], where)
    return None  # Distinct from the canonical string "null".


def _cell(cell, where):
    _fields(cell, "x read us state why parents wall", where)
    x = _json(cell["x"], where + ".x")
    _check(type(cell["why"]) is str, where + ".why")
    parents = _sequence(cell["parents"], where + ".parents")
    _check(all(type(i) is int and i >= 0 for i in parents), where + ".parents")
    wall = _time(cell["wall"], where + ".wall")
    times = _sequence(cell["us"], where + ".us", 4)
    total = sum(_time(t, where + ".us") for t in times)
    reads = _sequence(cell["read"], where + ".read", 4)
    a, b, c, d = [_observation(v, f"{where}.read[{i}]") for i, v in enumerate(reads)]
    if None in (a, b, c, d) or a != d or b != c:
        state = "unknown"
    else:
        state = "same" if a == b else "conflict"
    _check(cell["state"] == state, where + ".state")
    return x, state, total, wall


def _arm_totals():
    return dict(runs=0, calls=0, us=0, wall=0, block=0, open=0, unknown=0,
                new=0, first=[0] * _SLOTS, exhausted=0)


def audit(book):
    """Validate an already decoded book. Raise ValueError on inconsistent records."""
    _fields(book, "panel rounds items", "book")
    panel, rounds = book["panel"], book["rounds"]
    _check(panel in ("new", "archive", "mirror"), "book.panel")
    _check(type(rounds) is int and rounds == (16 if panel == "new" else 8), "book.rounds")
    items = _sequence(book["items"], "book.items")
    totals = dict(items=len(items), base_calls=0, base_us=0,
                  arms={arm: _arm_totals() for arm in _ARMS})
    required = {(arm, n) for arm in _ARMS for n in range(1, rounds + 1)}
    ids = set()
    for index, item in enumerate(items):
        loc = f"items[{index}]"
        _fields(item, "id binding prefix runs", loc)
        uid = item["id"]
        _check(type(uid) is str and uid and uid not in ids, loc + ".id")
        ids.add(uid)
        pair = _sequence(item["binding"], loc + ".binding", 2)
        _check(all(type(v) is str and v for v in pair), loc + ".binding")

        prefix = _sequence(item["prefix"], loc + ".prefix", None if panel == "archive" else _SLOTS)
        old, states = set(), set()
        for i, raw in enumerate(prefix):
            x, state, us, _ = _cell(raw, f"{loc}.prefix[{i}]")
            totals["base_us"] += us
            totals["base_calls"] += 4
            old.add(x)
            states.add(state)

        pending = required.copy()
        for j, run in enumerate(_sequence(item["runs"], loc + ".runs")):
            path = f"{loc}.runs[{j}]"
            _fields(run, "arm round cells decision prep exhausted", path)
            arm, n = run["arm"], run["round"]
            _check(type(arm) is str and type(n) is int and (arm, n) in pending, path + ".arm/round")
            pending.remove((arm, n))
            cells = _sequence(run["cells"], path + ".cells")
            short = run["exhausted"]
            _check(type(short) is bool and len(cells) <= _SLOTS and
                   short == (len(cells) < _SLOTS), path + ".exhausted/length")
            t = totals["arms"][arm]
            t["runs"] += 1
            t["wall"] += _time(run["prep"], path + ".prep")
            t["exhausted"] += int(short)
            seen = set()
            first = None
            unknown = short or "unknown" in states
            for k, cell in enumerate(cells):
                here = f"{path}.cells[{k}]"
                x, state, us, wall = _cell(cell, here)
                if arm == "R":
                    _check(x in old, here + ".x not in prefix")
                else:
                    _check(x not in old and x not in seen, here + ".x repeated")
                    seen.add(x)
                t["calls"] += 4
                t["us"] += us
                t["wall"] += wall
                if state == "conflict" and first is None:
                    first = k
                unknown |= state == "unknown"

            if "conflict" in states:
                decision = "block"
            elif first is not None:
                decision = "block"
                t["new"] += 1
                t["first"][first] += 1
            else:
                decision = "unknown" if unknown else "open"
            _check(run["decision"] == decision, path + ".decision")
            t[decision] += 1
        _check(not pending, loc + ".runs incomplete")
    return totals
