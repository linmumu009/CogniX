"""Optional offline second-engine replay of the supplemental mutation panel."""

from __future__ import annotations
import argparse
import json
from checks.engineering.ledger import text_hash, check, write_json
from checks.engineering_v8 import browser, WORKER
from .source import HERE
from .engines import Engines
from .portability import run, PANEL, FILE

REPORT = HERE / "panel-engine.json"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--calibrate", action="store_true")
    parser.add_argument("--create", action="store_true")
    flags = parser.parse_args()
    with browser() as (version, v8):
        engine = Engines(v8)
        run(calibration=True, engine=engine)
        if flags.calibrate:
            print(version, engine.report())
            return
        run(engine=engine)
    result = {
        "worker": text_hash(WORKER),
        "panel": text_hash(PANEL),
        "outcomes": text_hash(FILE),
        **engine.report(),
    }
    if flags.create:
        write_json(REPORT, {"chrome": version, **result})
    old = json.loads(REPORT.read_bytes())
    print(
        "browsers",
        old.pop("chrome"),
        version,
        result["counts"],
        "differences",
        len(engine.different),
    )
    check(result == old, "panel engine drift")


if __name__ == "__main__":
    main()
