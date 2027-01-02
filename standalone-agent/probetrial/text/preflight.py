"""Offline, read-only fixture preflight. JS is executed only by engineering.runner."""

from argparse import ArgumentParser
from hashlib import sha256
import json
import re

from engineering.runner import run_tests
from .controls import answer, controls
from .upstream import HERE, SPECS, cached, recover


def require(ok, message):
    if not ok:
        raise ValueError(message)


def key(x):
    return json.dumps(x, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False)


def load(name):
    return json.loads((HERE / (name + ".json")).read_bytes())


def legal(s, x):
    if "enum" in s:
        values = s["enum"]
        return (all(type(k) in (str, int) for k in values) and len(set(values)) == len(values)
                and type(x) in (str, int) and x in values)
    kind = s["type"]
    if kind == "integer":
        return type(x) is int and -(10**8) <= s["minimum"] <= x <= s["maximum"] <= 10**8
    if kind == "boolean":
        return type(x) is bool
    if kind == "string":
        chars = s["alphabet"]
        return (type(x) is str and len(chars) == len(set(chars)) >= 2 and not set(x).difference(chars)
                and 0 <= s["minLength"] <= len(x) <= s["maxLength"] <= 64)
    if kind == "array":
        return (type(x) is list and 0 <= s["minItems"] <= len(x) <= s["maxItems"] <= 16
                and all(legal(s["items"], v) for v in x))
    if kind == "object":
        props = s["properties"]
        return type(x) is dict and x.keys() == props.keys() and all(legal(props[k], v) for k, v in x.items())
    return False


def source_check(task, p, reader, pin, cache):
    name, version, repo, member, notice, changes = SPECS[task]
    require(p["repo"] == repo == pin["repo"] and set(reader) == {"source", "origin"}, task + " repo")
    require([pin[k] for k in ("package", "version", "member", "license_member", "changes")]
            == [name, version, member, notice, changes], task + " package")
    require(pin["license"] == "MIT" and pin["local"] == f"licenses/{task}.txt" and
            re.fullmatch("sha512-[A-Za-z0-9+/]{86}==", pin["integrity"]), task + " pins")
    # Some checkouts change line breaks. Restore the release-specific notice endings before hashing.
    lic = (HERE / pin["local"]).read_bytes().replace(b"\r\n", b"\n")
    if task == "t6":
        lic = lic.replace(b"\n", b"\r\n")
    require(sha256(lic).hexdigest() == pin["notice_sha256"], task + " license")
    require(sha256(reader["source"].encode()).hexdigest() == pin["reader_sha256"], task + " source")
    if cache is not None:
        require(cache[task] == pin["integrity"] and recover(task, cache[task]) == (reader, pin, lic),
                task + " cache reconstruction")


def patched(source, edits):
    for old, new in edits:
        require(old and old != new and source.count(old) == 1, "ambiguous patch")
        source = source.replace(old, new, 1)
    return source


def program(points, compare=True):
    pairs = key(points)
    return (
        "const read=load('unit.js'); for (const [x,y] of JSON.parse(" + key(pairs) + ")) {"
        "const result=read(x); if (!same(JSON.parse(JSON.stringify(result)),result)) throw Error();"
        + ("if (!same(result,y)) return false;" if compare else "")
        + "} return true;"
    )


def checks(task, p, reader, cases):
    seen = p["public"] + p["prior"]
    witnesses = {c["tag"]: c["witness"] for c in cases if not c["valid"]}
    require(set(p) == {"repo", "schema", "contract", "public", "prior"} and p["contract"]
            and min(len(p["public"]), len(p["prior"])) >= 3, task + " shape")
    require(len(witnesses) >= 2 and len(cases) - len(witnesses) >= 2, task + " case balance")
    require(len(cases) == len({c["tag"] for c in cases}), task + " duplicate tags")
    given = seen + list(witnesses.values())
    require(len(given) == len(set(map(key, given))), task + " overlapping inputs")
    all_inputs = {key(x): x for x in [*given, *controls(task, p["schema"])]}
    require(all(legal(p["schema"], x) for x in all_inputs.values()), task + " outside schema")
    pairs = [(x, answer(task, x)) for x in all_inputs.values()]
    samples = {str(i): pairs[i:i+32] for i in range(0, len(pairs), 32)}
    known = {f"point{i}": program([pairs[i]]) for i in range(len(seen))}
    versions, prior = set(), 0
    for c in cases:
        label = task + "/" + c["tag"]
        require(set(c) == {"tag", "edits", "valid", "witness", "why"} and type(c["valid"]) is bool
                and c["valid"] == (c["witness"] is None) and c["why"], label + " metadata")
        js = patched(reader["source"], c["edits"])
        require(js not in versions, label + " repeated source")
        versions.add(js)
        jobs = {**known, **{k: program(v, compare=c["valid"]) for k, v in samples.items()}}
        if not c["valid"]:
            x = c["witness"]
            jobs["witness"] = program([(x, answer(task, x))])
        got = run_tests({"unit.js": js}, jobs)
        require(got.keys() == jobs.keys(), label + " incomplete")
        if not c["valid"]:
            require(got.pop("witness") == "mismatch", label + " failed witness")
            old = [got.pop(f"point{i}") for i in range(len(p["public"]), len(seen))]
            require(set(old) <= {"pass", "mismatch"}, label + " prior error")
            prior += int("mismatch" in old)
        bad = {k: v for k, v in got.items() if v != "pass"}
        require(not bad, f"{label}: {bad}")
    require(reader["source"] in versions and any(c["valid"] and not c["edits"] for c in cases),
            task + " absent baseline")
    return len(pairs), len(witnesses), prior


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--cache", action="store_true", help="Also verify local npm archives and reconstruct readers")
    args = parser.parse_args()
    cache = cached() if args.cache else None
    pub, readers, cases, pins = map(load, ("public", "readers", "cases", "sources"))
    require(all(d.keys() == SPECS.keys() for d in (pub, readers, cases, pins)), "task inventory")
    require(len({p["repo"] for p in pub.values()}) == len(pub), "repository reuse")
    inputs = wrong = prior = 0
    for task, p in pub.items():
        source_check(task, p, readers[task], pins[task], cache)
        count, errors, known = checks(task, p, readers[task], cases[task])
        inputs += count
        wrong += errors
        prior += known
        print(f"{task}: {len(cases[task])} versions, {count} inputs, "
              f"{errors} witnesses, {known} found by prior", flush=True)
    print(f"Verified {len(pub)} projects, {sum(map(len,cases.values()))} versions, "
          f"{inputs} inputs, {wrong} errors, {prior} found by prior, cache={args.cache}.")


if __name__ == "__main__":
    main()
