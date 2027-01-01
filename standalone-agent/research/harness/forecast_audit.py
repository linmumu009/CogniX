"""Offline forecast ablation on the four sealed JS cases. Never a general JS cache."""
import argparse
from collections import Counter
import json
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from time import perf_counter_ns

from checks.engineering.ledger import check
from checks.twelve.__main__ import RECORDS, locked
from checks.twelve.tasks import setup
from deliberation.work import Bench, module
from discovery.record import digest, encode, load, save
from engineering.workspace import revision
from integrated_agent.runtime import Runtime
from model_agent.loop import Agent

HERE = Path(__file__).resolve().parent
ARCHIVE = "f19809fc0653ed75ca150830c1579fd187c9b852a89f5ecad32dffe5d2822406"


class Meter(Bench):
    """Local to one immutable trial. Only predictions use this adapter."""

    def __init__(self, task, rt, arm):
        super().__init__(task, rt)
        self.arm, self.predicting = arm, False
        self.counts, self.values = {}, {}
        self.elapsed = self.peak = 0

    def read(self, version, points):
        if not self.predicting:
            return super().read(version, points)
        check(self.binding == self.task.binding() and revision(self.versions[version]) == version,
              "different snapshot")
        # Ordered dispatch deduplicates equal versions before starting two reads.
        meter = self.counts.setdefault(version, Counter())
        keys = tuple(encode(x) for x in points)
        if self.arm == "D":
            prev = self.values.get(version, {})
            missing = [i for i, k in enumerate(keys) if k not in prev]
        else:
            old, cells = self.values.get(version, ((), []))
            reuse = old == keys or (self.arm == "P" and keys[:len(old)] == old)
            missing = list(range(len(old) if reuse else 0, len(keys)))
        meter.update(cells=len(missing), batches=bool(missing))
        actual = super().read(version, [points[i] for i in missing]) if missing else []
        if self.arm == "D":
            batch = {**prev, **{keys[i]: v for i, v in zip(missing, actual, strict=True)}}
            result = [batch[k] for k in keys]
        else:
            result = (cells if reuse else []) + actual
            batch = keys, result
        if self.arm != "R" and all(set(v) == {"value"} for v in result):
            self.values[version] = batch
        return result


class Replay(Agent):
    def forecasts(self, bodies, points):
        bench = self.bench
        self.check_scope()
        start = perf_counter_ns()
        bench.predicting = True
        try:
            result = super().forecasts(bodies, points)
        finally:
            bench.predicting = False
        bench.elapsed += perf_counter_ns() - start
        bench.peak = max(bench.peak, len(encode(bench.values)) if bench.values else 0)
        return result


def run(row, arm, rt):
    def decide(q):
        call = next(calls)
        check(call["request"] == digest(q), "first differing model input, stop here")
        return call["reply"]

    calls = iter(row["calls"])
    with TemporaryDirectory() as tmp:
        out = Path(tmp) / "fresh"
        start = perf_counter_ns()
        agent = Replay(*setup(row["name"]), out, runtime=rt)
        bench = agent.bench = Meter(agent.contract.task, rt, arm)
        result = agent.run(decide, 3)
        elapsed = perf_counter_ns() - start
        events = [json.loads(s) for s in (out / "steps.jsonl").read_text("utf8").splitlines()]
        check(digest(events) == digest(row["events"]) and result == row["result"], "changed trace")
        if result["submitted"]:
            files = {"port.js": (out / "src-copy/port.js").read_text("utf8")}
            check(revision(files) == result["delivery"]["version"], "different file")
    count = sum(bench.counts.values(), Counter())
    return dict(case=row["name"], arm=arm, ns=elapsed, forecast_ns=bench.elapsed,
                cache_bytes=bench.peak, cells=count["cells"], batches=count["batches"])


def challenge(old):
    # Reordering, same name/different source, repeated input, append and exact retries.
    plan = old["calls"][0]["reply"]["plan"]
    rt = Runtime()
    first = [{"s": x} for x in ("A", "A-_B", "_-Z")]
    batches = [first, first, first + [{"s": "-_"}], first[::-1]]
    for arm in "RBPD":
        bench = Meter(setup("old")[0].task, rt, arm)
        bench.predicting = True
        for key in ("body", "alternative"):
            files = module(plan[key])
            version = revision(files)
            bench.versions[version] = files
            for points in batches:
                fresh = Bench.read(bench, version, points)
                check(encode(fresh) == encode(bench.read(version, points)), "edge-case drift")
        expected = {"R": 26, "B": 20, "P": 14, "D": 8}
        check(sum(c["cells"] for c in bench.counts.values()) == expected[arm], "wrong reuse")


def totals(rows):
    return {k: sum(r[k] for r in rows) for k in ("cells", "batches", "ns", "forecast_ns")}


def summarize(data):
    for order in ("BPD", "DPB"):
        pairs = [b for b in data["rounds"] if b["order"] == order]
        for arm in order:
            ts = [totals([r for r in b["runs"] if r["arm"] == arm]) for b in pairs]
            print(order, arm, "cells/batches", ts[0]["cells"], ts[0]["batches"],
                  "first ms", round(ts[0]["ns"]/1e6), "warm medians ms", *[
                      round(median(t[k] for t in ts[1:])/1e6) if len(ts)>1 else "-"
                      for k in ("ns", "forecast_ns")])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rounds", type=int, default=10)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    check(1 <= args.rounds <= 10, "choose 1 to 10 rounds per order")
    check(not args.out or not args.out.exists(), "use a new output file")
    record = load(RECORDS)
    check(record["seal"] == locked() and digest(record) == ARCHIVE, "not sealed pilot")
    rows = record["rows"]
    challenge(rows[0])
    control = [run(row, "R", Runtime()) for row in rows]
    data = dict(archive=ARCHIVE, control=control, rounds=[])
    check(totals(control)["cells"] == 82, "changed reference")
    engines = {}
    for i in range(args.rounds):
        for order in ("BPD", "DPB"):
            runs = []
            for arm in order:
                samples = [run(row, arm, engines.setdefault((order, arm, row["name"]), Runtime()))
                           for row in rows]
                check(totals(samples)["cells"] == (76 if arm == "B" else 57), "changed cells")
                runs.extend(samples)
            data["rounds"].append(dict(order=order, iteration=i+1, runs=runs))
            print(order, i+1, "verified", flush=True)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        save(args.out, data)
    summarize(data)


if __name__ == "__main__":
    main()
