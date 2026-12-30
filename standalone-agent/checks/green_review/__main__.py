"""Offline checks only. This command never opens the desktop deployment or writes new results."""

from __future__ import annotations

import argparse
import subprocess
import sys
from checks.engineering.ledger import check
from checks.responsibility import ledger, grading
from . import compatibility, independent, publish, index, page, local, transfer, portability, intent
from . import diagnosis, engine_differences


def announce(message):
    print(message, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    speed = parser.add_mutually_exclusive_group()
    speed.add_argument(
        "--tables-only",
        action="store_true",
        help="Verify records and tabulations using Python only",
    )
    speed.add_argument(
        "--browser", action="store_true", help="Also check the offline Chrome replays"
    )
    opts = parser.parse_args()
    index.verify()
    rows = ledger.records()
    check(
        independent.audit(rows) == publish.read(compatibility.FILE)["independent"],
        "copy reconstruction drift",
    )
    announce("Paid records and independent copy reconstruction verified")
    if not opts.tables_only:
        ledger.verify()
        announce("Replaying all decisions, repairs, scores and paired reference tests")
        grading.grade(4)
        for file, replay in (
            (compatibility.FILE, compatibility.scan),
            (local.FILE, local.run),
            (transfer.FILE, transfer.run),
            (intent.FILE, intent.run),
            (diagnosis.FILE, lambda items: diagnosis.Followup().run(items)),
            (engine_differences.FILE, engine_differences.run),
        ):
            announce("Replaying " + file.name)
            compatibility.publish_or_check(file, replay(rows), False)
        compatibility.publish_or_check(intent.CONTROL, intent.label_controls(), False)
        portability.run(calibration=True)
        portability.run()

    publish.run()
    publish.publish_text(page.PAGE, page.build(), False)
    announce("Report and tables verified")
    if opts.browser:
        for module, flags in (
            ("engines", []),
            ("panel_engine", []),
            ("intent", ["--browser"]),
            ("engine_differences", ["--browser"]),
            ("diagnosis", ["--browser"]),
            ("browser_check", []),
        ):
            subprocess.run(
                [sys.executable, "-X", "utf8", "-B", "-m", "checks.green_review." + module, *flags],
                cwd=ledger.HOME,
                check=True,
            )
        announce("Second engine and report UI verified")


if __name__ == "__main__":
    main()
