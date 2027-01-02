"""Default: validate public inputs only. --freeze never reads readers. --verify needs a frozen draft."""
from argparse import ArgumentParser
import json
from pathlib import Path

from . import check, digest, encode, read, validate

HERE = Path(__file__).resolve().parent
PUBLIC = ("contract", "schema", "public", "prior")
MISSING = object()

# JSON.parse preserves keys such as "__proto__". Round-tripping alone can erase invalid data.
STRICT = r"""
function value(x, stack = new Set()) {
    if (x === null || typeof x === 'boolean' || Number.isFinite(x)) return true;
    if (typeof x === 'string') return !/[\uD800-\uDFFF]/u.test(x);
    if (typeof x !== 'object' || stack.has(x)) return false;
    const a = Array.isArray(x), keys = Object.keys(x);
    if (a ? x.length !== keys.length || keys.some((k,i)=>String(i)!==k)
          : ![null,Object.prototype].includes(Object.getPrototypeOf(x))) return false;
    if (Reflect.ownKeys(x).length !== keys.length + Number(a)) return false;
    stack.add(x);
    const ok = keys.every(k => value(k) && value(Object.getOwnPropertyDescriptor(x,k).value,stack));
    stack.delete(x);
    return ok;
}
const f=load('unit.js');
const run=()=>f(JSON.parse(input));
const original=run();
if (!value(original)) throw Error('invalid result');
const first=JSON.parse(JSON.stringify(original)), second=run();
if (!value(second) || !same(first,second)) throw Error('invalid or unstable result');
"""


def body(x, expected=MISSING):
    def literal(obj):
        return json.dumps(encode(obj).decode("utf8"))
    verdict = "true" if expected is MISSING else f"same(first, JSON.parse({literal(expected)}))"
    return f"const input={literal(x)};\n{STRICT}\nreturn {verdict};"


def verify(tasks, extra, readers):
    from engineering.runner import run_tests
    check(readers.keys() == tasks.keys(), "reader inventory")
    errors = {}
    count = 0
    for key, p in tasks.items():
        reader = readers[key]
        check(all(type(reader.get(k)) is str and reader[k].strip() for k in ("source", "origin")),
              f"{key} reader metadata")
        tests = {f"{g}[{i}]": body(x) for g in ("public", "prior") for i, x in enumerate(p[g])}
        tests.update({f"extra[{i}]": body(v["x"], v["want"]) for i, v in enumerate(extra[key])})
        results = run_tests({"unit.js": reader["source"]}, tests)
        check(results.keys() == tests.keys(), f"{key} missing guest result")
        failed = {k: v for k, v in results.items() if v != "pass"}
        if failed:
            errors[key] = failed
        count += len(tests)
    return dict(checked=count, errors=errors, readers=digest(readers))


def audit(folder, mode):
    tasks, groups = {}, {}
    for name in ("text", "values"):
        raw = read(folder.parent / name / "public.json")
        check(raw and tasks.keys().isdisjoint(raw), "empty or overlapping task groups")
        groups[name] = set(raw)
        tasks.update({k: {f: v[f] for f in PUBLIC} for k, v in raw.items()})
    extra = None if mode == "public" else read(folder / "extra.json")
    check(mode == "public" or type(extra) is dict, "missing independent tests")
    report = dict(mode=mode, tasks=validate(tasks, extra), public=digest(tasks))
    if mode == "public":
        return report
    report["extra"] = digest(extra)
    lock = folder / "draft.json"
    binding = dict(public=report["public"], extra=report["extra"])
    if mode == "freeze":
        with lock.open("xb") as out:
            out.write(encode(binding) + b"\n")
    elif mode == "verify":
        check(read(lock) == binding, "public or expected data changed since freeze")
        readers = {}
        for name, ids in groups.items():
            raw = read(folder.parent / name / "readers.json")
            check(raw.keys() == ids, f"{name} reader inventory")
            readers.update(raw)
        report.update(verify(tasks, extra, readers))
    else:
        raise ValueError("unknown stage")
    return report


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    for mode in ("freeze", "verify"):
        group.add_argument("--" + mode, dest="stage", action="store_const", const=mode)
    report = audit(HERE, parser.parse_args().stage or "public")
    print(json.dumps(report, ensure_ascii=True, sort_keys=True))
    if report.get("errors"):
        raise SystemExit(1)
