"""Exhaust the four finite input domains in disposable QuickJS guests."""

import argparse
import base64
import hashlib
import io
from itertools import product
import json
from pathlib import Path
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
    # Recover the single empty line after the MIT notice for byte-for-byte cache checks.
    if meta["copy"] == "licenses/extend-3.0.2.txt":
        license_data += b"\n"
    assert digest(license_data) == meta["license_sha256"]
    if not cache:
        return
    # The machine-local npm cache is optional. Never unpack a tar archive to disk.
    algo, encoded = meta["integrity"].split("-", 1)
    assert algo == "sha512"
    key = base64.b64decode(encoded, validate=True).hex()
    root = HERE.parents[2] / "runs/npm-cache/_cacache/content-v2/sha512"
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


def domain(schema):
    if "enum" in schema:
        yield from schema["enum"]
    elif schema["type"] == "integer":
        yield from range(schema["minimum"], schema["maximum"] + 1)
    elif schema["type"] == "boolean":
        yield from (False, True)
    elif schema["type"] == "array":
        values = list(domain(schema["items"]))
        for size in range(schema["minItems"], schema["maxItems"] + 1):
            for xs in product(values, repeat=size):
                yield list(xs)
    else:
        assert schema["type"] == "object"
        fields = schema["properties"]
        for values in product(*(domain(v) for v in fields.values())):
            yield dict(zip(fields, values))


def expected(task, x):
    if task == "d1":
        low, high = sorted((x["start"], x["end"]))
        return low <= x["value"] <= high
    if task == "d2":
        patch = x["patch"]
        return patch + x["base"][len(patch):] if x["deep"] else patch
    if task == "d3":
        return base64.b64encode(bytes(x)).decode("ascii")
    assert task == "d4"
    order = "little" if x["littleEndian"] else "big"
    return int.from_bytes(bytes(x["bytes"]), order, signed=x["signed"])


def key(x):
    return json.dumps(x, sort_keys=True, separators=(",", ":"), allow_nan=False)


def measure(source, tests):
    # Cap the guest's result payload. Each individual input has its own VM.
    mismatch = set()
    entries = list(tests.items())
    for pos in range(0, len(entries), 200):
        batch = dict(entries[pos:pos + 200])
        results = run_tests({"unit.js": source}, batch)
        assert results.keys() == batch.keys()
        for point, status in results.items():
            assert status in ("pass", "mismatch"), (point, status)
            if status == "mismatch":
                mismatch.add(point)
    return mismatch


def verify(task, info, source, cases, versions):
    points = list(domain(info["schema"]))
    assert len(points) == {"d1": 1331, "d2": 450, "d3": 781, "d4": 500}[task]
    tests = {}
    for x in points:
        tests[key(x)] = (
            f"const y = load('unit.js')({key(x)});"
            "JSON.stringify(y, (_, v) => {"
            " if (v === undefined || (typeof v === 'number' && !Number.isFinite(v))) throw Error();"
            " return v; });"
            f"return same(y, {key(expected(task, x))});"
        )
    assert len(points) == len(tests)
    public, prior = ({key(x) for x in info[name]} for name in ("public", "prior"))
    assert len(public) == len(info["public"]) == len(prior) == len(info["prior"]) == 3
    assert not public & prior and (public | prior) <= tests.keys()
    assert len(cases) == len({c["tag"] for c in cases}) == 4
    assert any(not c["edits"] and c["valid"] for c in cases)
    assert sum(c["valid"] for c in cases) == 2
    for case in cases:
        code = source
        for old, new in case["edits"]:
            assert old and code.count(old) == 1, (task, case["tag"], old)
            code = code.replace(old, new)
        version = digest(code.encode())
        assert version not in versions
        versions.add(version)
        mismatch = measure(code, tests)
        assert not mismatch & public, (task, case["tag"], "public")
        if case["valid"]:
            assert case["witness"] is None and not mismatch, (task, case["tag"], len(mismatch))
        else:
            assert key(case["witness"]) in mismatch - prior - public
        print(task, case["tag"], len(tests), "checked,", len(mismatch), "different,",
              len(mismatch & prior), "in prior", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", action="store_true", help="also verify local npm cache")
    args = parser.parse_args()
    public, readers, cases, sources = map(load, ("public", "readers", "cases", "sources"))
    assert public.keys() == readers.keys() == cases.keys() == sources.keys() == {"d1", "d2", "d3", "d4"}
    assert len({info["repo"].lower() for info in public.values()}) == 4
    versions = set()
    for task, info in public.items():
        source = readers[task]["source"]
        assert sources[task]["repo"] == info["repo"]
        check_source(sources[task], source, args.cache)
        verify(task, info, source, cases[task], versions)
    print(len(versions), "unique versions verified")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Preflight requires assertions")
    main()
