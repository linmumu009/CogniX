"""Export a committed copy, pin runtime files locally, and exercise it after extraction."""
from __future__ import annotations

from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from checks.eleven.campaign import ROOT
from checks.engineering.ledger import binary_hash, check
from checks.premise_review.bundle import verify as dependencies

PREFIX = "standalone-agent/"


def export():
    repo = ROOT.parent

    def git(*args):
        return subprocess.check_output(
            ["git", "-c", "safe.directory=" + repo.as_posix(), *args], cwd=repo
        )

    check(
        not git("status", "--porcelain", "--", "standalone-agent").strip(),
        "uncommitted research changes",
    )
    commit = git("rev-parse", "HEAD").decode().strip()
    stamp = datetime.fromtimestamp(int(git("show", "-s", "--format=%ct", commit)), timezone.utc)
    with ZipFile(BytesIO(git("archive", "--format=zip", commit, "standalone-agent"))) as z:
        files = {name: z.read(name) for name in z.namelist() if not name.endswith("/")}
    for name in files:
        check(
            "/node_modules/" not in name
            and ("/runs/" not in name or name == PREFIX + "runs/.gitignore"),
            "untracked output",
        )
    for name, p in dependencies().items():
        name = PREFIX + name.removeprefix("checks/premise_stress/")
        check(name not in files, "unexpected tracked dependency")
        files[name] = p.read_bytes()
    directory = ROOT / "runs"
    directory.mkdir(exist_ok=True)
    path = directory / f"standalone-agent-stage11-{commit[:12]}.zip"
    if not path.exists():
        with ZipFile(path, "x") as out:
            for name, raw in sorted(files.items()):
                check(
                    name.startswith(PREFIX)
                    and "\\" not in name
                    and ":" not in name
                    and ".." not in name.split("/"),
                    "unexpected archive path",
                )
                info = ZipInfo(name, date_time=stamp.timetuple()[:6])
                info.create_system = 3
                info.external_attr = 0o100644 << 16
                out.writestr(info, raw, compress_type=ZIP_DEFLATED, compresslevel=8)
    with TemporaryDirectory(prefix="independent-") as tmp, ZipFile(path) as check_zip:
        check(
            check_zip.namelist() == sorted(files)
            and all(check_zip.read(k) == v for k, v in files.items()),
            "archive content mismatch",
        )
        check_zip.extractall(tmp)
        work = Path(tmp) / "standalone-agent"
        for script in (
            "checks.eleven_review.verify",
            "unittest -q tests.test_eleven tests.test_eleven_review tests.test_eleven_extra tests.test_eleven_guard tests.test_eleven_boundary tests.test_eleven_witness",
            "deliberation deliberation/example.json --policy dispute --out runs/quick",
            "challenge_agent challenge_agent/example.json --out runs/repaired",
            "review_choice deliberation/example.json --out runs/rechecked",
        ):
            subprocess.run(
                [sys.executable, "-X", "utf8", "-B", "-S", "-m", *script.split()],
                cwd=work,
                check=True,
                timeout=360,
            )
        for name in ("quick", "repaired", "rechecked"):
            check((work / "runs" / name / "src-copy" / "port.js").is_file(), "missing working copy")
    print("archive", path, len(files), path.stat().st_size, binary_hash(path))


if __name__ == "__main__":
    export()
