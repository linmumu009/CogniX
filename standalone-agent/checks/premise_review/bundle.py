"""Local packaging only. Ship tracked research files and explicitly inventoried runtime dependencies."""

from __future__ import annotations
from io import BytesIO
from pathlib import PurePosixPath
import subprocess
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

from checks.engineering.ledger import check, binary_hash
from checks.green_review.source import package_root, archive, signatures
from checks.green_review.compatibility import publish_or_check
from checks.premise_stress.mutate import parser
from .history import HERE

HOME = HERE.parents[1]
DEPENDENCIES = HERE / "runtime.json"


def runtime():
    deps = {}

    def add(folder, base, rel):
        p = base / rel
        name = (PurePosixPath(folder) / rel).as_posix()
        check(
            p.is_file()
            and not p.is_symlink()
            and p.resolve().is_relative_to(base.resolve())
            and name not in deps
            and ".." not in name.split("/"),
            "unexpected runtime path",
        )
        deps[name] = p

    for k in ("commander", "diff", "yaml"):
        row = archive()[k]
        check(row["files"] == signatures(k), "package drift")
        root = package_root(k)
        for entry in ["LICENSE", "package.json"] + [row["folder"] + "/" + p for p in row["files"]]:
            add("checks/green_review/node_modules/" + k, root, entry)
    root = HOME / "engineering" / "node_modules"
    for pkg in ("@jitl", "quickjs-emscripten", "quickjs-emscripten-core"):
        for p in sorted((root / pkg).rglob("*")):
            if p.is_file():
                add("engineering/node_modules", root, p.relative_to(root).as_posix())
    ts = parser().parents[1]
    for part in ("lib/typescript.js", "LICENSE.txt", "ThirdPartyNoticeText.txt", "package.json"):
        add("checks/premise_stress/node_modules/typescript", ts, part)
    return deps


def verify(create=False):
    deps = runtime()
    fingerprints = {k: binary_hash(p) for k, p in deps.items()}
    check(len(deps) == 250, "different offline runtime")
    publish_or_check(DEPENDENCIES, fingerprints, create)
    return deps


def pack():
    root = HOME.parent

    def git(*args):
        return subprocess.check_output(
            ["git", "-c", "safe.directory=" + root.as_posix(), *args], cwd=root
        )

    check(
        not git("status", "--porcelain", "--", "standalone-agent").strip(),
        "uncommitted research changes",
    )
    commit = git("rev-parse", "HEAD").decode().strip()
    deps = verify()
    data = git("archive", "--format=zip", commit, "standalone-agent")
    with ZipFile(BytesIO(data)) as source:
        files = {n: source.read(n) for n in source.namelist() if not n.endswith("/")}
    check(
        not any(
            "/node_modules/" in n or ("/runs/" in n and n != "standalone-agent/runs/.gitignore")
            for n in files
        ),
        "unexpected tracked output",
    )
    for name, path in deps.items():
        files["standalone-agent/" + name] = path.read_bytes()
    directory = HOME / "runs"
    directory.mkdir(exist_ok=True)
    out = directory / ("standalone-agent-stage9-" + commit[:12] + ".zip")
    if not out.exists():
        with ZipFile(out, "x") as z:
            for name, payload in sorted(files.items()):
                info = ZipInfo(name, date_time=(2026, 12, 31, 0, 0, 0))
                info.external_attr = 0o100644 << 16
                z.writestr(info, payload, compress_type=ZIP_DEFLATED, compresslevel=8)
    with ZipFile(out) as z:
        check(
            len(z.namelist()) == len(files) and set(z.namelist()) == set(files),
            "invalid zip contents",
        )
        for name, payload in files.items():
            check(
                name.startswith("standalone-agent/")
                and ".." not in name.split("/")
                and "\\" not in name
                and ":" not in name
                and z.read(name) == payload,
                "unsafe or corrupt entry",
            )
    print(out.name, len(files), out.stat().st_size, binary_hash(out))


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    m = p.add_mutually_exclusive_group()
    m.add_argument("--create", action="store_true")
    m.add_argument("--pack", action="store_true")
    a = p.parse_args()
    if a.pack:
        pack()
    else:
        verify(a.create)
