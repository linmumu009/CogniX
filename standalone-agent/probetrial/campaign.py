"""Seal inputs, then measure under opaque IDs. There are no API clients in this experiment."""
import argparse
import gzip
import json
from hashlib import sha256
from random import Random
from time import perf_counter_ns
import os
from discovery.record import encode, digest, save, load
from .agent import Agent, Grant, ARMS, LIMIT, SEED, micros
from .catalog import HERE, BATCH, collect, PROFILES
from .machine import Machine
from .validate import certify
from .domain import check

SEAL = BATCH / "design.json"
TRACES = BATCH / "traces.json"
PINNED = """__init__.py domain.py explore.py catalog.py agent.py guest.cjs machine.py campaign.py
validate.py PROTOCOL.md CONTROLS.md ../engineering/package-lock.json ../engineering/guest.cjs
../engineering/runner.py ../discovery/record.py ../decision_agent/model.py
../feedbacktrial/design.py ../feedbacktrial/batch/analysis.json ../feedbacktrial/batch/records.json
../feedbacktrial/batch/unseen.json""".split()


def signature():
    paths = set(PINNED)
    for folder in (
        "text",
        "values",
        "audit",
        "recount",
        "../feedbacktrial/text",
        "../feedbacktrial/values",
    ):
        for p in (HERE / folder).rglob("*"):
            if p.is_file() and p.suffix in (".txt", ".json", ".py", ".js", ".cjs"):
                paths.add(p.relative_to(HERE).as_posix())
    hashes = {
        k: sha256((HERE / k).read_text("utf8").encode("utf8")).hexdigest() for k in sorted(paths)
    }
    return dict(programs=hashes, seed=SEED, arms=ARMS, limit=LIMIT, rounds=PROFILES)


def pack(path, data):
    raw = encode(data).encode()
    with path.open("xb") as f:
        with gzip.GzipFile(filename="", mode="wb", fileobj=f, mtime=0, compresslevel=6) as out:
            out.write(raw)
        f.flush()
        os.fsync(f.fileno())
    return sha256(raw).hexdigest()


def unpack(path, key):
    with gzip.open(path, "rb") as f:
        raw = f.read()
    check(sha256(raw).hexdigest() == key, "artifact changed " + path.name)
    return json.loads(raw)


def inputs(panel):
    return BATCH / (panel + "-inputs.json.gz")


def trace(panel):
    return BATCH / (panel + "-receipts.json.gz")


def lock():
    check(not SEAL.exists(), "design already frozen")
    BATCH.mkdir(exist_ok=True)
    base = signature()
    evidence = certify(*collect("new")[:2])
    panels = {}
    for panel in PROFILES:
        plans, labels, excluded = collect(panel)
        # The measurement job only opens the program bundle. Explanations and labels stay out.
        data = dict(labels=labels, excluded=excluded)
        if panel == "new":
            data.update(certification=evidence)
        save(BATCH / (panel + "-truth.json"), data)
        check(plans.keys() == labels.keys(), "incomplete labels")
        panels[panel] = dict(n=len(plans), inputs=pack(inputs(panel), plans), truth=digest(data))
        print(
            panel,
            len(plans),
            "packages",
            len(excluded),
            "outside authority or no submission",
            flush=True,
        )
    check(base == signature(), "input changed during preparation")
    save(SEAL, dict(**base, panels=panels))
    print("frozen", len(base["programs"]), digest(load(SEAL)), flush=True)


def locked():
    seal = load(SEAL)
    check(seal == dict(**signature(), panels=seal["panels"]), "design drift")
    return seal


def restore(panel, seal, verify=True):
    meta = seal["panels"][panel]
    info = load(BATCH / (panel + "-truth.json"))
    programs = unpack(inputs(panel), meta["inputs"])
    check(len(programs) == meta["n"] and digest(info) == meta["truth"], "altered panel")
    if verify:
        originals, labels, excluded = collect(panel)
        check(
            digest(originals) == meta["inputs"]
            and digest(labels) == digest(info["labels"])
            and excluded == info["excluded"],
            "inputs no longer reproducible",
        )
    return programs, info


def schedule(panel, plans):
    keys = sorted(plans)
    Random(str(SEED) + panel).shuffle(keys)
    return keys


def order(item, rep):
    arms = list(ARMS)
    Random(digest([SEED, "order", item, rep])).shuffle(arms)
    return arms


def session(machine, p):
    binding = machine.mount(p["programs"])
    grant = Grant("designated", p["contract"], tuple(binding))
    return Agent(p["schema"], p["public"], p["prior"], grant, machine)


def acquire(panel, plans, seal_id):
    items = []
    rounds = PROFILES[panel]
    with Machine() as m:
        # Exercise transport and compiler before the clocked sample. Not billed to any arm.
        from .machine import program

        cold = program("module.exports=x=>x;")
        m.mount([cold, cold])
        m.compare(0)
        start = m.count
        for i, key in enumerate(schedule(panel, plans), 1):
            p = plans[key]
            init = perf_counter_ns()
            agent = session(m, p)
            prep = micros(init)
            agent.begin()
            current = dict(
                id=key,
                contract=p["contract"],
                binding=list(m.bindings),
                prefix=agent.prefix,
                mount=prep,
                runs=[],
            )
            for rep in range(1, rounds + 1):
                for arm in order(key, rep):
                    current["runs"].append(agent.trial(arm, rep))
            items.append(current)
            if i % 8 == 0 or i == len(plans):
                print(panel, i, "/", len(plans), "guest evaluations", m.count - start, flush=True)
        calls = m.count - start
    return dict(panel=panel, rounds=rounds, seal=seal_id, items=items, calls=calls)


def run():
    check(not TRACES.exists(), "closed experiment")
    seal = locked()
    registered = {}
    for panel in PROFILES:
        data = unpack(inputs(panel), seal["panels"][panel]["inputs"])
        path = trace(panel)
        # A local offline restart may resume a full panel; no partial scores are reselected.
        if path.exists():
            prior = load(path.with_suffix(".stamp"))
            check(prior["seal"] == digest(seal), "unbound records")
            book = unpack(path, prior["payload"])
        else:
            book = acquire(panel, data, digest(seal))
            prior = dict(seal=digest(seal), payload=pack(path, book))
            save(path.with_suffix(".stamp"), prior)
        check(book["panel"] == panel and book["seal"] == digest(seal), "trace drift")
        registered[panel] = dict(key=prior["payload"], calls=book["calls"])
    check(locked() == seal, "inputs changed during measurement")
    save(TRACES, dict(seal=digest(seal), panels=registered))
    print("closed", sum(x["calls"] for x in registered.values()), digest(load(TRACES)), flush=True)


def read(panel, seal):
    ledger = load(TRACES)
    check(ledger["seal"] == digest(seal), "wrong trace lock")
    row = ledger["panels"][panel]
    stamp = load(trace(panel).with_suffix(".stamp"))
    check(stamp == dict(seal=digest(seal), payload=row["key"]), "broken panel stamp")
    book = unpack(trace(panel), row["key"])
    check(
        book["panel"] == panel
        and book["seal"] == ledger["seal"]
        and book["calls"] == row["calls"]
        and book["rounds"] == PROFILES[panel],
        "different trace",
    )
    return book


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("lock", "run"))
    args = parser.parse_args()
    {"lock": lock, "run": run}[args.operation]()
