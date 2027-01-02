"""Independent, offline B/H receipt audit. Only the public JS domains run in QuickJS."""

import json
from pathlib import Path

from engineering.runner import run_tests


_ROOT = Path(__file__).resolve().parents[2]
_MISSING = object()


def _check(ok, what):
    if not ok:
        raise ValueError(what)


def _contracts():
    rules = {}
    for prefix, folder, first in [("b", "actiontrial/inquiry", 1), ("h", "fieldtrial/investigation", 4)]:
        base = _ROOT / folder
        public, authority = [json.loads((base / f"{file}.json").read_bytes())
                             for file in ("public", "authority")]
        for n in range(first, 7):
            key = f"b{n}"
            names = tuple(public[key]["sources"])
            source = authority[key]["source"]
            _check(len(names) == 2 and (source is None or source in names), "invalid authority")
            rules[prefix + str(n)] = (names, source, authority[key]["valid"])
    return rules


def _encode(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=True, separators=(",", ":"), allow_nan=False)


def _unique(pairs):
    obj = dict(pairs)
    _check(len(obj) == len(pairs), "duplicate key")
    return obj


def _decode(text):
    try:
        value = json.loads(text, object_pairs_hook=_unique)
        _encode(value)
        return value
    except (TypeError, ValueError, RecursionError, OverflowError):
        return _MISSING


def _equal(a, b):
    # JSON structural equality. bool is not a number here, even deep inside a list.
    if type(a) in (float, int) and type(b) in (float, int):
        return a == b
    if type(a) is not type(b):
        return False
    if isinstance(a, list):
        return len(a) == len(b) and all(_equal(x, y) for x, y in zip(a, b))
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(_equal(a[k], b[k]) for k in a)
    return a == b


def _judge(rules, inputs):
    # Only the pinned JS predicate is code. All arguments enter via quoted JSON text.
    jobs = {}
    for task, text in inputs:
        body = rules[task][2]
        jobs[task, text] = (
            "const ok=(function(x){\n" + body + "\n})(JSON.parse(" + _encode(text) + "));"
            "if (typeof ok !== 'boolean') throw Error(); return ok;"
        )
    answers = {}
    keys = list(jobs)
    for start in range(0, len(keys), 64):
        cases = {k: jobs[k] for k in keys[start:start + 64]}
        result = run_tests({}, cases)
        _check(result.keys() == cases.keys() and set(result.values()) <= {"pass", "mismatch"},
               "JS domain check inconclusive")
        answers.update({k: v == "pass" for k, v in result.items()})
    return answers


def _events(task, row):
    reads = {"open": [], "probe": []}
    for e in row["events"]:
        if e["kind"] != "read":
            continue
        data = e["assistant"]
        if "queries" in data:
            texts = [v["input"] for v in data["queries"]]
            phase = "open"
        else:
            texts = [_encode(x) if row["arm"] == "S" else x for x in data["inputs"]]
            phase = "probe" if data.get("action") == "probe" else "open"
        _check(1 <= len(texts) <= 3 and not reads[phase] and not reads["probe"], "read sequence")
        for text, receipt in zip(texts, e["receipts"], strict=True):
            _check(type(text) is str and receipt["input"] == text, "receipt input mismatch")
            x = _decode(text)
            key = None if x is _MISSING else (task, _encode(x))
            reads[phase].append((key, x, receipt))
    return reads


def _point(receipt, valid, malformed, names, source, strict):
    diagnostic = receipt.get("kind") == "invalid_arguments"
    cells = receipt.get("readings", {})
    _check(not (diagnostic and "readings" in receipt), "diagnostic with readings")
    _check(set(cells) <= {"candidate", *names}, "foreign reader")
    values = {}
    for name, cell in cells.items():
        _check(type(cell) is dict and set(cell) in ({"result"}, {"error"}), "unknown cell")
        if "result" in cell:
            values[name] = cell["result"]
    pair = valid and all(n in values for n in names)
    bound = valid and source is not None and source in values and "candidate" in values
    measured = valid and bool(values)
    return dict(
        valid=valid, invalid=not valid, syntax_error=malformed, diagnostic=diagnostic,
        gate_disagreement=diagnostic != (malformed or (strict and not valid)),
        returned=bool(values), invalid_returned=bool(values) and not valid,
        measured=measured, complete=valid and len(values) == 3,
        candidate_read=valid and "candidate" in values,
        reader_read=valid and any(name in values for name in names),
        false=valid and any(v is False for v in values.values()),
        null=valid and any(v is None for v in values.values()),
        empty=valid and any(v == "" for v in values.values()),
        source_pair=pair, source_gap=pair and not _equal(values[names[0]], values[names[1]]),
        bound_pair=bound, bound_gap=bound and not _equal(values["candidate"], values[source]),
    )


def _relation(x, invalid, seen):
    # Each accepted B/H input has exactly one field by its JS contract.
    _check(type(x) is dict and len(x) == 1, "single-field contract changed")
    value = next(iter(x.values()))
    if any(_equal(value, bad) for bad in invalid):
        return "same"
    if any(_equal(x, original) for original in seen):
        return "repeat"
    return "changed" if invalid else "unknown"


def _path(task, arm, reads, choice, rules, answers):
    names, source, _ = rules[task]
    invalid, seen, probe_points = [], [], []
    output = {"source": source, "choice": choice}
    columns = _point({}, False, False, names, source, False).keys()
    for phase in ("open", "probe"):
        stats = dict.fromkeys(columns, 0)
        for key, x, receipt in reads[phase]:
            valid = key is not None and answers[key]
            flags = _point(receipt, valid, key is None, names, source, arm != "U")
            for name, flag in flags.items():
                stats[name] += flag
            if phase == "open":
                if key is not None:
                    (seen if valid else invalid).append(x)
            else:
                relation = _relation(x, invalid, seen) if valid else "invalid"
                if source is None:
                    flags.update(bound_pair=None, bound_gap=None)
                probe_points.append(dict(relation=relation, **flags))
        if source is None:
            stats.update(bound_pair=None, bound_gap=None)
        output[phase] = dict(n=len(reads[phase]), **stats)
    first = output["open"]
    output.update(
        open_all_valid=bool(first["n"]) and first["invalid"] == 0,
        eligible=bool(first["diagnostic"]) and choice,
        invalid_opportunity=bool(first["invalid"]) and choice,
        recovered=bool(first["diagnostic"]) and choice and bool(output["probe"]["measured"]),
        same_measured=sum(p["relation"] == "same" and p["measured"] for p in probe_points),
        changed_measured=sum(p["relation"] == "changed" and p["measured"] for p in probe_points),
        probe_points=probe_points,
    )
    return output


def _index(rows):
    result = {r["id"]: r for r in rows}
    _check(len(result) == len(rows), "duplicate identifier")
    return result


def audit(groups, records, scores):
    """Join caller-supplied lists by ID and return JSON-safe facts, never source or inputs."""
    rules = _contracts()
    by_group, by_score = _index(records), _index(scores)
    pending, jobs = {}, {}
    for gid, group in _index(groups).items():
        task = group["task"]
        if task[0] not in ("b", "h"):
            continue
        record = by_group[gid]
        for row in record["rows"]:
            uid, arm = row["id"], row["arm"]
            _check(uid not in pending and task in rules, "duplicate path or unrecognized task")
            _check(arm in (("U", "E", "S") if task[0] == "b" else ("U", "E")), "unexpected arm")
            _check(all(type(i) is int and 0 <= i < len(record["calls"]) for i in row["calls"]),
                   "bad call index")
            calls = [record["calls"][i] for i in row["calls"]]
            choice = any(c["phase"] == "choice" for c in calls)
            reads = _events(task, row)
            _check(not reads["probe"] or choice, "probe without choice")
            for points in reads.values():
                jobs.update((key, None) for key, _, _ in points if key is not None)
            # Only carry over compact scoring labels. An endpoint never determines a measurement.
            score = {k: v for k, v in by_score[uid].items() if type(v) is bool or
                     (k in ("status", "outcome", "result", "verdict", "grade", "label", "score")
                      and type(v) in (str, int, float) and len(str(v)) <= 40)}
            meta = dict(id=uid, group=gid, task=task, arm=arm, op=row["op"], score=score)
            pending[uid] = (meta, choice, reads)
    answers = _judge(rules, jobs)
    rows = []
    for meta, choice, reads in pending.values():
        facts = _path(meta["task"], meta["arm"], reads, choice, rules, answers)
        rows.append(dict(**meta, **facts))
    return {"rows": rows}
