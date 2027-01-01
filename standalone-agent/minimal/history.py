"""Local admission only, conditioned on existing green drafts. No new proposals or repairs."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
import json

from checks.lineage import ledger, tickets, runtime
from checks.engineering_review.review import independent_lines
from checks.green_review.independent import command
from engineering.workspace import revision
from .core import Ticket, Intent, stamp, observe
from .store import Copy


HERE = Path(__file__).parent
ARCHIVE = "d8bac60195470f1eed13c5dfd2dfad19f11811175a7e2252ce9a11a094ba889a"
SEAL = "9ab7a87f81d31d18fba50579b9564c501107c9bbe193862cfc11fe1a63d9d419"
ARMS = ("public", "fixed", "alarm", "both")


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def admit(base, goal, files, domain, runner, readings, gate):
    """A hypothetical standing instruction for each arm. No expected grade is passed."""
    with TemporaryDirectory() as tmp:
        t = Ticket(
            domain,
            1,
            stamp(base),
            goal,
            runner,
            tuple((op, "pass") for op in gate),
            frozenset({"verify", "publish"}),
        )
        db = Copy.start(Path(tmp) / "copy.db", t, base)
        t = db.read()[0]
        intent = Intent(t.key, stamp(files), "submit")
        facts = [observe(t, files, op, readings[op]) for op in gate]
        result = db.commit(intent, files, facts)
        applied = result.action == "done"
        current, actual, _ = db.read()
        require(
            result.reason in ("committed", "counterexample", "unreliable_measurement")
            and current.epoch == 1 + int(applied)
            and actual == (files if applied else base),
            "unexpected effect",
        )
        return result.reason


def replay_probes(change, rounds, verify):
    lab = runtime.lab()
    states = []
    for stage in rounds:
        traces = lab.study(change, stage["experiments"])
        if verify:
            require(stamp(traces) == stamp(stage["results"]), "different experimental observation")
        states.extend(r["status"] for r in traces)
    return states, lab.cost["cells"]


def eligible(row):
    trial = row["trial"]
    key, name, start = trial["key"], trial["name"], trial["start"]
    t = tickets.get(name)
    files = (
        independent_lines(t.base, command(row, "initial", "generate"))
        if start == "sample"
        else tickets.paired(name, start == "fault")
    )
    change = t.change(files)
    require(
        revision(files) == row["initial"] and change.binding() == row["binding"], "different draft"
    )
    rounds = row["arms"]["discover"]["investigations"]
    calls = [
        c for c in row["calls"] if c["arm"] == "discover" and c["purpose"] in ("design", "refine")
    ]
    require(len(calls) == len(rounds), "investigation cost mismatch")
    tests = {**t.public, **t.fixed}
    require(len(tests) == len(t.public) + 4 and "alarm" not in tests, "suite collision")
    visible = runtime.checks(files, tests)
    require(
        set(visible) == set(tests) and all(visible[op] == "pass" for op in t.public), "not green"
    )
    probe, cells = replay_probes(change, rounds, True)
    readings = {op: v if v in ("pass", "mismatch") else None for op, v in visible.items()}
    # Pass here means only that the proposed stop rule did not trigger.
    readings["alarm"] = "mismatch" if "witness" in probe else "pass"
    runner = stamp([SEAL, tests, [stage["experiments"] for stage in rounds]])
    decisions = {}
    for arm in ARMS:
        gate = list(t.public)
        if arm in ("fixed", "both"):
            gate.extend(t.fixed)
        if arm in ("alarm", "both"):
            gate.append("alarm")
        decisions[arm] = admit(t.base, t.request, files, key, runner, readings, gate)

    # Later upstream tests, paired alternative and labels are only used AFTER the four effects.
    withheld = runtime.checks(files, t.hidden)
    require(
        set(withheld) == set(t.hidden) and withheld[runtime.LATER] in ("pass", "mismatch"),
        "no oracle",
    )
    upstream = withheld[runtime.LATER] == "pass"
    full = all(v == "pass" for v in (*visible.values(), *withheld.values()))
    opposite = None
    if start != "sample":
        require(upstream == full == (start == "control"), "historical calibration")
        other = t.change(tickets.paired(name, start != "fault"))
        opposite, _ = replay_probes(other, rounds, False)
        require(len(opposite) == len(probe), "unpaired experiment")
    return dict(
        id=key,
        name=name,
        start=start,
        panel=trial["panel"],
        version=stamp(files),
        public=len(t.public),
        fixed=len(t.fixed),
        experiments=len(probe),
        design_calls=len(calls),
        cells=cells,
        probe=probe,
        opposite=opposite,
        decisions=decisions,
        upstream=upstream,
        full=full,
    )


def summarize(rows, lens):
    def counts(arm):
        pairs = [(r["decisions"][arm] == "committed", r[lens]) for r in rows]
        return dict(
            good=pairs.count((True, True)),
            wrong=pairs.count((True, False)),
            held_good=pairs.count((False, True)),
            held_bad=pairs.count((False, False)),
        )

    return {arm: counts(arm) for arm in ARMS}


def run():
    records = ledger.records()
    require(stamp(ledger.locked()) == SEAL and stamp(records) == ARCHIVE, "lineage archive changed")
    excluded = [r["trial"]["key"] for r in records if not r["arms"]]
    require(excluded == ["h008", "h020", "h024"], "changed admission")
    with ThreadPoolExecutor(4) as pool:
        cases = list(pool.map(eligible, [r for r in records if r["arms"]]))
    panels = {}
    for label, n in [("historical", 16), ("fresh", 5)]:
        rows = [r for r in cases if r["panel"] == label]
        require(len(rows) == n, "wrong panel")
        cost = {
            k: sum(r[k] for r in rows)
            for k in ("public", "fixed", "experiments", "design_calls", "cells")
        }
        panels[label] = dict(
            n=n, cost=cost, upstream=summarize(rows, "upstream"), full=summarize(rows, "full")
        )
    return dict(excluded=excluded, panels=panels, cases=cases)


if __name__ == "__main__":
    data = run()
    require(
        data == json.loads((HERE / "history.json").read_bytes()), "historical comparison changed"
    )
    print(json.dumps(data["panels"], ensure_ascii=False))
