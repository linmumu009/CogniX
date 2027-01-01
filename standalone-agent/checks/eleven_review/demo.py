"""Replay one recorded task into a new local copy. Never delegates to a live provider."""
from __future__ import annotations

from argparse import ArgumentParser
from pathlib import Path
from shutil import copyfile
from checks.eleven.campaign import archive, schedule
from checks.eleven.services import NAMES
from checks.eleven_extra.campaign import sources
from checks.eleven_witness import campaign as control
from checks.engineering.ledger import check
from deliberation.choice import POLICIES
from deliberation.session import Session
from deliberation.work import module
from discovery.record import encode, load, save, digest
from engineering.workspace import revision


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    which = parser.add_subparsers(dest="op", required=True)
    record = which.add_parser("replay")
    record.add_argument("topic", choices=NAMES)
    record.add_argument("mode", type=int, choices=(0, 1))
    record.add_argument("--policy", choices=POLICIES, default="decision")
    again = which.add_parser("challenge")
    again.add_argument("switches", choices=control.SETTINGS)
    again.add_argument("--block", type=int, choices=range(16), default=0)
    a = parser.parse_args()
    if a.op == "replay":
        data = archive()
        row, d, m, spec = next(
            (r, d, m, spec)
            for r, (d, m, spec) in zip(data["items"], schedule(), strict=True)
            if (d.name, m) == (a.topic, a.mode)
        )
        task = d.task(m)
        reader = d.lookup(m)
        choices, _ = sources(data, row)
        policy = a.policy
        cost = 3
        cut = spec["cut"]
        expected = row["paths"][policy]
    else:
        control.frozen()
        key, base, first, evidence = next(r for r in control.setups() if r[0] == a.switches)
        task = next(
            t
            for section, n, t in control.panels(base, evidence)
            if section == "unseen" and n == a.block
        )
        reader = control.lookup(key, task)
        group = load(control.FILE)[key]
        bank = {revision(module(b)): b for pool in control.proposals() for b in pool}
        choices = [bank[k] for k in [first, *group["options"][:3]]]
        policy = "dispute"
        cost = 1
        cut = ""
        expected = next(
            r["path"] for r in group["trials"] if r["section"] == "unseen" and r["index"] == a.block
        )

    folder = a.out
    folder.mkdir(exist_ok=False, parents=True)
    if a.op == "challenge":
        copyfile(control.HERE / "LICENSE.txt", folder / "LICENSE.txt")

    def emit(kind, record):
        with (folder / "steps.jsonl").open("a", encoding="utf8") as f:
            f.write(encode(dict(event=kind, record=record)) + "\n")

    session = Session(task, dict(plan=dict(op="propose", bodies=choices)))
    actual = session.run(policy, cost, reader, folder, cut=cut, emit=emit)
    check(digest(actual) == digest(expected), "different from the registered decision")
    save(folder / "result.json", dict(actual, **session.snapshot()))
    for step in actual["decision"]["steps"]:
        print(
            "ask",
            encode(step["input"]),
            "actual",
            encode(step["receipts"][0]["output"]),
            "withdrawn",
            [i + 1 for i in step["withdrawn"]],
        )
    check(actual["delivery"] and actual["delivery"]["submitted"], "held")
    print("matched", actual["version"], folder / "src-copy" / "port.js")


if __name__ == "__main__":
    main()
