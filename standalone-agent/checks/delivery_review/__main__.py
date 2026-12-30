"""Verify both seventh-stage datasets offline. No desktop connection or write operation."""

from __future__ import annotations
import argparse
import subprocess
import sys
from checks.green_review.compatibility import publish_or_check
from checks.lineage import ledger, grading
from . import followup, gates, limits, memory, publish, reconcile


def offline(module, *flags, browser=False):
    cmd = [sys.executable, "-X", "utf8", "-B", "-u"]
    if not browser:
        cmd.append("-S")
    subprocess.run([*cmd, "-m", "checks." + module, *flags], check=True, cwd=ledger.HOME)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    mode = cli.add_mutually_exclusive_group()
    mode.add_argument(
        "--tables-only", action="store_true", help="Audit evidence and tables without JS engines"
    )
    mode.add_argument(
        "--browser", action="store_true", help="Also repeat in a temporary offline Chrome profile"
    )
    a = cli.parse_args()
    publish_or_check(publish.COVER, publish.inventory(), False)
    flags = ["--tables-only"] if a.tables_only else ["--browser"] if a.browser else []
    offline("green_review", *flags, browser=a.browser)
    cumulative = reconcile.reports()
    limits.run()
    followup.verify_tables()
    if not a.tables_only:
        print("Replaying earlier and later upstream assertions", flush=True)
        ledger.preflight()
        grading.run()
        followup.run()
    for later in (False, True):
        reconcile.verify(later)
        if not a.tables_only:
            gates.run(later)
            memory.run(later)
    publish.run()
    if a.browser:
        offline("lineage", "browser", browser=True)
        offline("delivery_review.gates", "--browser", browser=True)
        offline("delivery_review.memory", "--browser", browser=True)
        offline("delivery_review.followup", "--browser", browser=True)
        offline("delivery_review.browser", browser=True)
    print("Verified both studies. Original usage including connection checks", cumulative)


if __name__ == "__main__":
    main()
