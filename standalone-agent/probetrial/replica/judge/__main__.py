"""Independent replica controls. Readers are opened only after validating both frozen groups."""
import argparse
import json
from pathlib import Path

from probetrial.audit import check, digest, encode, read, validate
from probetrial.audit.__main__ import PUBLIC, verify

HERE = Path(__file__).resolve().parent
GROUPS = {k: [f"{k[0]}{i}" for i in range(1, 5)] for k in ("data", "forms")}


def audit(mode):
    tasks = {}
    for folder, ids in GROUPS.items():
        raw = read(HERE.parent / folder / "public.json")
        check(raw.keys() == set(ids), f"{folder} public inventory")
        tasks.update({k: {part: raw[k][part] for part in PUBLIC} for k in ids})
    if mode == "public":
        return dict(public=digest(tasks), tasks=validate(tasks))
    extra = read(HERE / "extra.json")
    check(type(extra) is dict and all(len(rows) == 8 for rows in extra.values()), "eight per task")
    report = dict(mode=mode, tasks=validate(tasks, extra))
    binding = dict(public=digest(tasks), extra=digest(extra))
    record = HERE / "draft.json"
    if mode == "freeze":
        with record.open("xb") as out:
            out.write(encode(binding) + b"\n")
    elif mode == "verify":
        check(read(record) == binding, "public or extra drift")
        readers = {}
        for folder, ids in GROUPS.items():
            raw = read(HERE.parent / folder / "readers.json")
            check(raw.keys() == set(ids), f"{folder} reader inventory")
            readers.update(raw)
        report.update(verify(tasks, extra, readers))
    else:
        raise ValueError("unknown stage")
    return {**report, **binding}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    stages = parser.add_mutually_exclusive_group()
    for stage in ("freeze", "verify"):
        stages.add_argument("--" + stage, dest="stage", action="store_const", const=stage)
    report = audit(parser.parse_args().stage or "public")
    print(json.dumps(report, sort_keys=True, ensure_ascii=True))
    if report.get("errors"):
        raise SystemExit(1)
