"""Rebuild one retained attempt in a fresh folder under runs/. Offline only."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

from comparison.broker import load, save
from comparison.episode import ARMS
from comparison.native import ROOT
from copy_agent.files import Data, Refusal, directory, require, safe_name, stamp

from .field_audit import FIELD, FROZEN, replay, verify


def retain(folder: Path, case: Data, row: Data) -> Data:
    safe_name(folder.name)
    require(directory(folder.parent) == directory(ROOT / "runs"), "只能在 runs 内新建一级目录")
    require(not os.path.lexists(folder), "目标已存在，拒绝覆盖")
    where = directory(folder.parent) / folder.name
    actual = replay(case, row, where)
    record: Data = {
        "frozen": FROZEN,
        "trial": stamp(row),
        "id": case["id"],
        "arm": row["arm"],
        "status": actual["status"],
        "reasons": actual["reasons"],
        "final": actual["final"],
        "recorded_probes": row["history"],
        "model_requests": 0,
        "experiment": actual["readings"],
        "verified": actual["verified"],
        "copy": actual["copy"],
    }
    save(where / "replay.json", record)
    return record


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("task", help="t01 to t24")
    ap.add_argument("arm", choices=ARMS)
    ap.add_argument("destination", type=Path, help="nonexistent directory such as runs/see-t01")
    args = ap.parse_args()
    _, _, rows = verify()
    row = next((r for r in rows if (r["id"], r["arm"]) == (args.task, args.arm)), None)
    if row is None:
        ap.error("该任务没有此组记录，原生 CLI 只覆盖 t01 至 t06")
        return
    case = next(c for c in load(FIELD / "sealed.json")["tasks"]["cases"] if c["id"] == row["id"])
    try:
        rec = retain(args.destination, case, row)
    except (Refusal, OSError) as exc:
        ap.error(str(exc))
        return
    print(json.dumps(rec, ensure_ascii=False, indent=2))
    if rec["verified"]:
        print(args.destination / rec["copy"]["path"])


if __name__ == "__main__":
    main()
