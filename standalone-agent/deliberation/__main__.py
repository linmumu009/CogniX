"""Offline migration using user-supplied drafts and an authorized lookup table."""
from __future__ import annotations
from argparse import ArgumentParser
from pathlib import Path

from discovery.record import encode, load, save
from .choice import Offer, POLICIES
from .loop import Task
from .session import Session


def main():
    p = ArgumentParser(description="Choose a JS implementation using limited reference calls.")
    p.add_argument("job", type=Path)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--policy", choices=POLICIES, default="decision")
    p.add_argument("--serial", action="store_true")
    opt = p.parse_args()
    data = load(opt.job)
    task = Task(
        data["text"],
        tuple(data["public"]),
        tuple(Offer(r["input"], r["cost"]) for r in data["questions"]),
        data["source"],
    )
    table = {encode(r["input"]): r["output"] for r in (*data["public"], *data["questions"])}

    def lookup(x):
        return task.source, table[encode(x)]

    def reply(key):
        return {"plan": {"op": "propose", "bodies": data[key]}}

    opt.out.mkdir(parents=True, exist_ok=False)
    runner = Session(task, reply("drafts"), parallel=not opt.serial)

    def log(kind, row):
        with (opt.out / "steps.jsonl").open("a", encoding="utf8") as f:
            f.write(encode(dict(event=kind, record=row)) + "\n")

    repair = (lambda q: reply("repair")) if "repair" in data else None
    row = runner.run(opt.policy, data["budget"], lookup, opt.out, repair=repair, emit=log)
    save(opt.out / "result.json", dict(row, **runner.snapshot()))
    for step in row["decision"]["steps"]:
        print(step["plan"]["why"], step["input"], "withdrawn", step.get("withdrawn", []))
    if not row["delivery"] or not row["delivery"]["submitted"]:
        print("no delivery", row["decision"]["reason"])
        raise SystemExit(1)
    print("verified on observed calls", opt.out / "src-copy" / "port.js")


if __name__ == "__main__":
    main()
