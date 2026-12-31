"""Rebuild redistributable source snapshots from locally fetched public Git object stores."""
from __future__ import annotations
from functools import lru_cache
from hashlib import sha1, sha256
from pathlib import Path
import json
import subprocess
from discovery.record import encode

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
CORPUS = HERE / "corpus"
REPOS = {
    "semver": "npm/node-semver",
    "array": "d3/d3-array",
    "format": "d3/d3-format",
    "ramda": "ramda/ramda",
}
PICKS = {
    "semver": ["bea6028", "9c8692a", "a7ab13a", "5f3ca13"],
    "array": ["bec0354", "cdd37e4", "2e7ffcc", "4e126a7"],
    "format": ["73413b9", "6522f86", "932d0c1", "228409f"],
    "ramda": ["5c8f6e6", "e31ee01", "f64d990", "f6fd605"],
}
IDS = [h for batch in zip(*PICKS.values(), strict=True) for h in batch]


def blob_id(data):
    return sha1(b"blob %d\0" % len(data) + data, usedforsecurity=False).hexdigest()


def export(pool: Path):
    objects = {}
    refs = {}
    for k, remote in REPOS.items():
        path = (pool / k).resolve(strict=True)
        args = ["git", "-c", "safe.directory=" + path.as_posix(), "-C", str(path)]

        def git(*cmd):
            return subprocess.check_output([*args, *cmd]).decode("utf8").strip()

        if (
            git("remote", "get-url", "origin").removesuffix(".git")
            != "https://github.com/" + remote
        ):
            raise ValueError("wrong source " + k)
        licenses = {}
        for h in PICKS[k]:
            after = git("rev-parse", h + "^{commit}")
            parent = git("rev-parse", after + "^")
            if not after.startswith(h):
                raise ValueError("commit mismatch")
            modified = git("diff", "--name-only", parent, after).splitlines()

            def read(commit):
                files = {}
                for line in git("ls-tree", "-r", commit).splitlines():
                    props, name = line.split("\t", 1)
                    mode, typ, oid = props.split()
                    if name in ["LICENSE", "LICENSE.txt"]:
                        licenses[oid] = name
                        continue
                    dirs = (
                        ("functions/", "ranges/", "classes/", "internal/")
                        if k == "semver"
                        else (("source/",) if k == "ramda" else ("src/",))
                    )
                    if (
                        (
                            name.startswith(dirs)
                            or k == "semver"
                            and name in ["index.js", "preload.js"]
                        )
                        and name.endswith(".js")
                        or name in modified
                        and name.startswith("test/")
                        and name.endswith(".js")
                    ):
                        if mode != "100644" or typ != "blob":
                            raise ValueError("non-source file")
                        files[name] = oid
                return files

            old, new = read(parent), read(after)
            if {p for p in old if not p.startswith("test/")} != {
                p for p in new if not p.startswith("test/")
            } or old.keys() - new.keys():
                raise ValueError((h, old.keys() ^ new.keys()))
            refs[h] = dict(
                project=k,
                remote=remote,
                base=parent,
                fix=after,
                title=git("show", "--format=%s", "-s", after),
                date=git("show", "--format=%as", "-s", after),
                tree=old,
                delta={p: v for p, v in new.items() if v != old.get(p)},
            )
        needed = sorted(
            {
                oid
                for r in refs.values()
                if r["project"] == k
                for field in ["tree", "delta"]
                for oid in r[field].values()
            }
            | set(licenses)
        )
        raw = subprocess.check_output(
            [*args, "cat-file", "--batch"], input=("\n".join(needed) + "\n").encode()
        )
        pos = 0
        for want in needed:
            stop = raw.index(b"\n", pos)
            oid, kind, n = raw[pos:stop].decode().split()
            pos = stop + 1
            body = raw[pos : pos + int(n)]
            pos += int(n) + 1
            if oid != want or kind != "blob" or blob_id(body) != oid:
                raise ValueError("invalid Git object")
            objects[oid] = body.decode("utf8")
            if oid in licenses:
                p = CORPUS / "licenses" / (k + "-" + oid[:8] + ".txt")
                p.parent.mkdir(exist_ok=True, parents=True)
                p.write_bytes(body)
        for r in refs.values():
            if r["project"] == k:
                r["licenses"] = sorted(licenses)
    (CORPUS / "refs.json").write_bytes(
        (json.dumps(refs, indent=2, ensure_ascii=False, sort_keys=True) + "\n").encode()
    )
    (CORPUS / "blobs.jsonl").write_bytes(
        "".join(encode([oid, objects[oid]]) + "\n" for oid in sorted(objects)).encode()
    )
    print(
        len(refs),
        "repairs,",
        len(objects),
        "distinct blobs",
        sha256((CORPUS / "blobs.jsonl").read_bytes()).hexdigest(),
    )


@lru_cache(maxsize=1)
def catalog():
    refs = json.loads((CORPUS / "refs.json").read_bytes())
    objects = dict(json.loads(line) for line in (CORPUS / "blobs.jsonl").read_bytes().splitlines())
    if set(refs) != set(IDS) or any(blob_id(body.encode()) != oid for oid, body in objects.items()):
        raise ValueError("invalid corpus")
    for h, meta in refs.items():
        k = meta["project"]
        if h not in PICKS[k] or not meta["fix"].startswith(h) or meta["remote"] != REPOS[k]:
            raise ValueError("source mismatch")
        for oid in meta["licenses"]:
            if (CORPUS / "licenses" / (k + "-" + oid[:8] + ".txt")).read_bytes() != objects[
                oid
            ].encode():
                raise ValueError("license mismatch")
    return refs, objects


def tree(h, patched=False, tests=False):
    refs, objects = catalog()
    r = refs[h]
    ids = r["tree"] | (r["delta"] if patched else {})
    return {p: objects[ids[p]] for p in sorted(ids) if p.startswith("test/") == tests}


if __name__ == "__main__":
    import sys

    export(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "runs" / "tenth-sources")
