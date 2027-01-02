"""Offline fixture checks. From standalone-agent, run with -B -S -m probetrial.values.preflight."""

import argparse
import base64
import calendar
from collections import Counter, deque
import hashlib
import io
import json
from pathlib import Path
from random import Random
import tarfile

from engineering.runner import run_tests

HERE = Path(__file__).resolve().parent


def load(name):
    return json.loads((HERE / (name + ".json")).read_bytes())


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check_source(meta, reader, cache):
    assert digest(reader.encode()) == meta["source_sha256"]
    license_data = (HERE / meta["copy"]).read_text(encoding="utf-8").encode()
    assert digest(license_data) == meta["license_sha256"]
    if not cache:
        return
    # The machine-local npm cache is optional. Never unpack a tar archive to disk.
    algo, encoded = meta["integrity"].split("-", 1)
    assert algo == "sha512"
    key = base64.b64decode(encoded, validate=True).hex()
    root = HERE.parents[1] / "runs/npm-cache/_cacache/content-v2/sha512"
    data = (root / key[:2] / key[2:4] / key[4:]).read_bytes()
    assert hashlib.sha512(data).hexdigest() == key
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        def member(path):
            item = archive.getmember("package/" + path)
            assert item.isfile()
            return archive.extractfile(item).read()

        package = json.loads(member("package.json"))
        for field in ("name", "version", "license"):
            assert package[field] == meta[field]
        assert meta["repo"] in str(package["repository"])
        assert member(meta["license_file"]) == license_data
        assert digest(member(meta["path"])) == meta["file_sha256"]


def legal(s, x):
    if "enum" in s:
        return type(x) is str and x in s["enum"]
    if s["type"] == "integer":
        return type(x) is int and s["minimum"] <= x <= s["maximum"]
    if s["type"] == "string":
        return (type(x) is str and s["minLength"] <= len(x) <= s["maxLength"]
                and set(x) <= set(s["alphabet"]))
    if s["type"] == "array":
        return (type(x) is list and s["minItems"] <= len(x) <= s["maxItems"]
                and all(legal(s["items"], v) for v in x))
    assert s["type"] == "object"
    props = s["properties"]
    return (type(x) is dict and x.keys() == props.keys()
            and all(legal(props[k], v) for k, v in x.items()))


def expected(task, x):
    """Parallel reading of the eight public contracts, without executing JS here."""
    if task == "v1":
        days, r = divmod(abs(x), 86_400_000)
        hours, r = divmod(r, 3_600_000)
        minutes, r = divmod(r, 60_000)
        seconds, ms = divmod(r, 1000)
        fields = dict(days=days, hours=hours, minutes=minutes, seconds=seconds,
                      milliseconds=ms, microseconds=0, nanoseconds=0)
        return {k: -v if x < 0 else v for k, v in fields.items()}
    if task == "v2":
        q, reads = deque(), []
        for op in x:
            if op == "clear":
                q.clear()
            elif op.startswith("put"):
                q.append(int(op[3:]))
            else:
                reads.append(q[0] if q else None)
                if op == "take" and q:
                    q.popleft()
        return dict(reads=reads, pending=list(q), size=len(q))
    if task == "v3":
        return sorted(x["left"]) == sorted(x["right"])
    if task == "v4":
        radix = 2**32
        total = sum(row["hi"] * radix + row["lo"] % radix for row in x)
        hi, lo = divmod(total, radix)
        return dict(hi=hi, lo=lo)
    if task == "v5":
        pointers = [""]
        properties = {row["name"]: row["count"] for row in x}
        for name, count in properties.items():
            path = "/properties/" + name.translate(str.maketrans({"~": "~0", "/": "~1"}))
            pointers.append(path)
            pointers.extend(f"{path}/anyOf/{i}" for i in range(count))
        return pointers
    if task == "v6":
        table = {name: i for i, name in enumerate(x)}
        return list({k.lower(): v for k, v in table.items()}.items())
    if task == "v7":
        counts = Counter(x["labels"])
        values = [counts[n] for n in x["labels"]]
        return dict(original=values if x["depth"] < 2 else [0] * len(values), copy=values)
    assert task == "v8"
    return calendar.monthrange(x["year"], x["month"])


def extra(task):
    """Local contract smoke checks only. No probing strategy or trial results are imported."""
    rng = Random(16471)
    for i in range(80):
        if task == "v1":
            yield rng.randint(-100_000_000, 100_000_000)
        elif task == "v2":
            yield rng.choices(["put0", "put1", "put2", "take", "peek", "clear"], k=i % 17)
        elif task == "v3":
            series = rng.choices(range(-2, 4), k=i % 9)
            yield dict(left=series, right=series[::-1] if i % 2 else series[1:])
        elif task == "v4":
            words = range(-100_000_000, 100_000_001)
            yield [dict(hi=rng.choice(words), lo=rng.choice(words)) for _ in range(i % 9)]
        elif task == "v5":
            names = ["", "a", "a", "b-c", "~~/", "a/~", "~//~/~"]
            yield [dict(name=rng.choice(names), count=rng.randrange(4)) for _ in range(i % 9)]
        elif task == "v6":
            yield rng.choices(["a", "A", "BC", "bC", "", "-", "_", "ABac"], k=i % 13)
        elif task == "v7":
            yield dict(labels=rng.choices(range(-3, 5), k=i % 11), depth=i % 4)
        else:
            yield dict(year=rng.choice([1800, 1900, 1928, 1993, 2000, 2100, 2200]), month=i % 12 + 1)


def evaluate(task, public, source, rows):
    inputs = {f"{group}{i}": x for group in ("public", "prior")
              for i, x in enumerate(public[group])}
    assert len(public["public"]) >= 3 and len(public["prior"]) >= 3
    assert len({json.dumps(x, sort_keys=True) for x in inputs.values()}) == len(inputs)
    assert len(rows) >= 4 and len({r["tag"] for r in rows}) == len(rows)
    assert any(not r["edits"] and r["valid"] for r in rows)
    assert sum(r["valid"] for r in rows) >= 2 and sum(not r["valid"] for r in rows) >= 2
    versions, caught = set(), []
    for case in rows:
        tag = case["tag"]
        code = source
        for old, new in case["edits"]:
            assert old and code.count(old) == 1, (task, tag, old)
            code = code.replace(old, new)
        assert code not in versions
        versions.add(code)
        points = inputs.copy()
        if case["valid"]:
            assert case["witness"] is None
            points.update({f"proof{i}": r["witness"] for i, r in enumerate(rows) if not r["valid"]})
            points.update({f"cross{i}": x for i, x in enumerate(extra(task))})
        else:
            assert case["witness"] not in inputs.values()
            points["witness"] = case["witness"]
        tests = {}
        for name, x in points.items():
            assert legal(public["schema"], x), (task, name, x)
            tests[name] = (
                f"const out = load('unit.js')({json.dumps(x)});"
                "JSON.stringify(out, (k,v) => {if(v === undefined || "
                "(typeof v === 'number' && !Number.isFinite(v))) throw Error(); return v;});"
                f"return same(out,{json.dumps(expected(task, x))});"
            )
        results = run_tests({"unit.js": code}, tests)
        for name, status in results.items():
            if name.startswith("prior") and not case["valid"] and status == "mismatch":
                caught.append(tag)
                continue
            assert status == ("mismatch" if name == "witness" else "pass"), (task, tag, name, status)
    print(task, len(versions), "versions OK, prior detects", ", ".join(sorted(set(caught))) or "none")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", action="store_true", help="also verify the local npm cache")
    args = parser.parse_args()
    public, readers, cases, sources = map(load, ("public", "readers", "cases", "sources"))
    assert public.keys() == readers.keys() == cases.keys() == sources.keys() == {f"v{i}" for i in range(1, 9)}
    assert len({v["repo"].lower() for v in public.values()}) == len(public)
    for key, task in public.items():
        reader = readers[key]["source"]
        assert sources[key]["repo"] == task["repo"]
        check_source(sources[key], reader, args.cache)
        evaluate(key, task, reader, cases[key])


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Preflight requires assertions")
    main()
