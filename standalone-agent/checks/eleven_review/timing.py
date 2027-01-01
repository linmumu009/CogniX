"""Local timing only. Interleave the two dispatch modes on the same frozen jobs."""
from __future__ import annotations

import argparse
from dataclasses import asdict
from statistics import median
from time import perf_counter_ns

from checks.eleven.campaign import archive, schedule
from checks.eleven_extra.campaign import sources
from checks.engineering.ledger import check
from deliberation.work import Bench
from discovery.record import digest, load, save
from integrated_agent.runtime import Runtime
from .audit import HERE

FILE = HERE / "timing.json"


def batches():
    data = archive()
    for j, (row, (d, m, _)) in enumerate(zip(data["items"], schedule(), strict=True)):
        if m:
            continue
        versions, slate = sources(data, row)
        expected = digest([asdict(f) for f in slate])
        for i in range(5):
            order = ["serial", "parallel"]
            if (j // 2 + i) % 2:
                order.reverse()
            yield d.task(m), versions, dict(
                name=d.name,
                iteration=i,
                order=order,
                digest=expected,
                cache="hot" if i else "empty",
            )


def measure():
    records = []
    for task, versions, header in batches():
        if header["iteration"] == 0:
            runtimes = {k: Runtime() for k in header["order"]}
        times = {}
        for key in header["order"]:
            engine = Bench(task, runtimes[key])
            t = perf_counter_ns()
            obs = engine.predict(versions, parallel=key == "parallel")
            times[key] = perf_counter_ns() - t
            check(digest([asdict(f) for f in obs]) == header["digest"], "forecast changed")
        records.append(dict(header, ns=times))
        if len(records) % 5 == 0:
            print(header["name"], flush=True)
    return records


def verify(records=None):
    records = load(FILE) if records is None else records
    for row, (_, _, header) in zip(records, batches(), strict=True):
        check(row == dict(header, ns=row["ns"]), "unpaired timing")
        check(
            set(row["ns"]) == set(header["order"])
            and all(type(x) is int and x > 0 for x in row["ns"].values()),
            "invalid observation",
        )
    out = {}
    for cache in ("empty", "hot"):
        values = [(r["ns"]["serial"], r["ns"]["parallel"]) for r in records if r["cache"] == cache]
        out[cache] = dict(
            n=len(values),
            faster=sum(a > b for a, b in values),
            serial_ms=median(a for a, b in values) / 1e6,
            parallel_ms=median(b for a, b in values) / 1e6,
            paired_fraction=median((a - b) / a for a, b in values),
        )
    return out


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--create", action="store_true")
    group.add_argument("--measure", action="store_true")
    opt = parser.parse_args()
    if opt.create or opt.measure:
        check(not opt.create or not FILE.exists(), "timing already recorded")
        samples = measure()
        print(verify(samples))
        if opt.create:
            save(FILE, samples)
    else:
        print(verify())
