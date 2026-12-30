"""File-level publication inventory. Git history supplies the independent version anchor."""

from __future__ import annotations

import argparse
from pathlib import Path
from checks.engineering.ledger import text_hash
from checks.responsibility import ledger, grading
from . import page
from .source import HERE
from .compatibility import publish_or_check

INDEX = HERE / "inventory.json"


def contents() -> dict[str, str]:
    files = [page.PAGE, ledger.SEAL, ledger.RECEIPTS, grading.GRADES]
    for ext in ("py", "js", "html", "css", "md", "csv", "json"):
        files.extend(p for p in HERE.glob("*." + ext) if p != INDEX)
    files.extend((ledger.HOME / "tests").glob("test_green*.py"))

    def relative(p: Path) -> str:
        return p.relative_to(ledger.HOME).as_posix()

    return {relative(p): text_hash(p) for p in sorted(files)}


def verify(create=False):
    publish_or_check(INDEX, contents(), create)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    verify(p.parse_args().create)
