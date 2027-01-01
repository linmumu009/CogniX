"""Create and test a reproducible research snapshot from committed files only."""
from __future__ import annotations
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo
from checks.engineering.ledger import check, binary_hash
from checks.premise_review.bundle import verify as dependencies
from checks.tenth.sources import ROOT


def pack():
    repo = ROOT.parent

    def git(*args):
        return subprocess.check_output(
            ["git", "-c", "safe.directory=" + repo.as_posix(), *args], cwd=repo
        )

    check(not git("status", "--porcelain", "--", "standalone-agent").strip(), "uncommitted work")
    commit = git("rev-parse", "HEAD").decode().strip()
    date = datetime.fromtimestamp(int(git("show", "-s", "--format=%ct", commit)), timezone.utc)
    with ZipFile(BytesIO(git("archive", "--format=zip", commit, "standalone-agent"))) as f:
        files = {k: f.read(k) for k in f.namelist() if not k.endswith("/")}
    check(
        not any(
            "/node_modules/" in k or ("/runs/" in k and k != "standalone-agent/runs/.gitignore")
            for k in files
        ),
        "unexpected output",
    )
    for name, p in dependencies().items():
        # Both the old mutation audit and the standalone agent search this common parent.
        name = name.removeprefix("checks/premise_stress/")
        key = "standalone-agent/" + name
        check(key not in files, "duplicate dependency")
        files[key] = p.read_bytes()
    path = ROOT / "runs" / ("standalone-agent-stage10-" + commit[:12] + ".zip")
    with ZipFile(path, "x") as z:
        for key, raw in sorted(files.items()):
            check(
                key.startswith("standalone-agent/")
                and "\\" not in key
                and ":" not in key
                and ".." not in key.split("/"),
                "untrusted entry",
            )
            info = ZipInfo(key, date_time=date.timetuple()[:6])
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            z.writestr(info, raw, compress_type=ZIP_DEFLATED, compresslevel=8)
    with TemporaryDirectory() as d, ZipFile(path) as z:
        check(
            len(z.namelist()) == len(files) and all(z.read(k) == v for k, v in files.items()),
            "archive drift",
        )
        z.extractall(d)
        folder = Path(d) / "standalone-agent"
        for args in [
            ["-m", "checks.tenth"],
            ["-m", "checks.tenth_review", "account"],
            ["-m", "checks.tenth_review", "compare"],
            ["-m", "checks.tenth_review.verify"],
            ["-m", "unittest", "-q", "tests.test_tenth", "tests.test_tenth_review"],
            [
                "-m",
                "integrated_agent",
                "integrated_agent/example/job.json",
                "--script",
                "integrated_agent/example/plans.json",
                "--out",
                "runs/demo",
            ],
        ]:
            subprocess.run(
                [sys.executable, "-B", "-S", "-X", "utf8", *args],
                cwd=folder,
                check=True,
                timeout=240,
            )
    print(path.name, len(files), path.stat().st_size, binary_hash(path))


if __name__ == "__main__":
    pack()
