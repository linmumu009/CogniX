"""Locked out-of-project replication, using the very same measurement protocol as new."""
from argparse import ArgumentParser
from collections import Counter
from contextlib import nullcontext
from hashlib import sha256

from discovery.record import digest, encode, load, save
from .agent import reading
from .campaign import acquire, locked, pack, schedule, unpack
from .catalog import BATCH, HERE, edited, item
from .domain import Domain, check
from .machine import Machine, program
from .validate import match

ROOT = HERE / "replica"
DIR = ROOT / "batch"
DESIGN = DIR / "design.json"
INPUT = DIR / "inputs.json.gz"
TRUTH = DIR / "truth.json"
TRACE = DIR / "receipts.json.gz"
LEDGER = DIR / "traces.json"
EXTRA = ROOT / "judge" / "extra.json"
BANKS = ("data", "forms")
MAX_ENUM = 1500


def signature():
    paths = [HERE / "repeat.py", HERE / "REPLICATION.md"]
    for name in (*BANKS, "judge"):
        paths.extend(
            p
            for p in (ROOT / name).rglob("*")
            if p.is_file() and p.suffix in (".json", ".py", ".txt", ".js", ".cjs")
        )
    return dict(
        main=digest(locked()),
        programs={
            p.relative_to(HERE).as_posix(): sha256(p.read_text("utf8").encode()).hexdigest()
            for p in sorted(paths)
        },
    )


def material():
    plans, grades = {}, {}
    repos = {
        r["repo"]
        for k in ("new", "archive")
        for r in load(BATCH / (k + "-truth.json"))["labels"].values()
    }
    for part in BANKS:
        pub, readers, cases = [
            load(ROOT / part / (name + ".json")) for name in ("public", "readers", "cases")
        ]
        check(
            set(pub) == set(readers) == set(cases) == {part[0] + str(i) for i in range(1, 5)},
            "replication coverage",
        )
        for task, p in pub.items():
            source = readers[task]["source"]
            check(p["repo"] not in repos, "reused project " + p["repo"])
            repos.add(p["repo"])
            check(
                len(p["public"]) == len(p["prior"]) == 3 and len(cases[task]) == 4,
                "invalid replication size",
            )
            versions = set()
            correct = 0
            for c in cases[task]:
                candidate = edited(source, c["edits"])
                h = digest(candidate)
                key = digest(["replica", task, c["tag"], h])[:16]
                check(key not in plans and h not in versions, "duplicate version")
                versions.add(h)
                plans[key] = item(
                    key,
                    p["contract"],
                    p["schema"],
                    p["public"],
                    p["prior"],
                    [program(candidate), program(source)],
                )
                check(
                    type(c["valid"]) is bool and (c["witness"] is None) == c["valid"],
                    "unlabeled version",
                )
                correct += int(c["valid"])
                grades[key] = dict(
                    repo=p["repo"],
                    task=task,
                    bank=part,
                    tag=c["tag"],
                    valid=c["valid"],
                    original=candidate == source,
                    witness=c["witness"],
                    why=c["why"],
                )
            check(correct == 2 and digest(source) in versions, "missing positive control")
    return plans, grades


def certify(plans, grades):
    independent = load(EXTRA)
    check(set(independent) == {x["task"] for x in grades.values()}, "extra checks")
    results = {}
    with Machine() as m:
        for key, p in plans.items():
            label = grades[key]
            domain = Domain(p["schema"])
            tests = independent[label["task"]]
            prefix = p["public"] + p["prior"]
            given = prefix + [t["x"] for t in tests]
            check(
                len(tests) == 8 and len({domain.rank(x) for x in given}) == 14,
                "duplicate private inputs",
            )
            m.mount(p["programs"])

            def run(x):
                raw = [out for out, _ in m.compare(x)]
                state = reading(raw)
                check(state != "unknown", "missing measurement " + key)
                check(state == "same" or not label["valid"], "equivalent variant disputed " + key)
                return raw, state == "conflict"

            prior = [i for i, x in enumerate(prefix) if run(x)[1]]
            check(all(i >= 3 for i in prior), "public case failed " + key)
            extra = []
            for i, test in enumerate(tests):
                obs, different = run(test["x"])
                check(
                    match(obs[1], test["want"]),
                    "independent author disputes source " + label["task"],
                )
                if different:
                    extra.append(i)
            witness = None
            if not label["valid"]:
                x = label["witness"]
                check(domain.rank(x) not in {domain.rank(t) for t in prefix}, "old witness")
                raw, diff = run(x)
                check(diff, "bad witness " + key)
                witness = dict(candidate=raw[0]["value"], source=raw[1]["value"])
            results[key] = dict(prior=prior, extra=extra, witness=witness)
    return dict(calls=m.count, results=results)


def lock():
    check(not DESIGN.exists() and not LEDGER.exists(), "replication already locked")
    pin = signature()
    plans, grades = material()
    proof = certify(plans, grades)
    check(signature() == pin, "materials changed")
    info = dict(labels=grades, certification=proof)
    DIR.mkdir(exist_ok=True)
    save(TRUTH, info)
    save(DESIGN, dict(**pin, inputs=pack(INPUT, plans), truth=digest(info), n=len(plans)))
    print("replica locked", digest(load(DESIGN)), len(plans), proof["calls"], flush=True)


def sealed():
    data = load(DESIGN)
    check(
        data == dict(**signature(), inputs=data["inputs"], truth=data["truth"], n=32),
        "replica drift",
    )
    return data


def run():
    check(not LEDGER.exists() and not TRACE.exists(), "replica already measured")
    seal = sealed()
    data = unpack(INPUT, seal["inputs"])
    # The opaque IDs are new. The 'new' profile uses the same rounds and method as the main.
    book = acquire("new", data, digest(seal))
    check(seal == sealed(), "replication changed")
    save(
        LEDGER,
        dict(
            seal=digest(seal), panels={"replica": dict(key=pack(TRACE, book), calls=book["calls"])}
        ),
    )
    print("replica closed", book["calls"], digest(load(LEDGER)), flush=True)


def read_replica():
    seal = sealed()
    entry = load(LEDGER)
    data = unpack(INPUT, seal["inputs"])
    truth = load(TRUTH)
    check(digest(truth) == seal["truth"] and entry["seal"] == digest(seal), "replica label drift")
    trace = entry["panels"]["replica"]
    book = unpack(TRACE, trace["key"])
    check(
        book["panel"] == "new"
        and book["seal"] == entry["seal"]
        and book["rounds"] == 16
        and book["calls"] == trace["calls"]
        and [r["id"] for r in book["items"]] == schedule("new", data),
        "wrong replica",
    )
    return data, truth, book


def freeze(name, report, create):
    path = DIR / (name + ".json")
    if create and not path.exists():
        save(path, report)
    check(report == load(path), "replica replay changed " + name)


def verify(execute=False, create=False):
    from .recount import audit
    from .verify import ablate, recalc

    data, truth, book = read_replica()
    check(encode(material()) == encode((data, truth["labels"])), "changed candidate")
    if execute:
        check(certify(data, truth["labels"]) == truth["certification"], "replica eligibility drift")
    masked = Counter()
    counts = audit(book)
    with Machine() if execute else nullcontext() as machine:
        for record in book["items"]:
            p = data[record["id"]]
            recalc(record, p, book["rounds"], machine)
            masked.update(ablate(record, p))
        if machine:
            check(machine.count == book["calls"], "different call count")
    result = dict(recount=counts, masked=dict(masked))
    freeze("recount", result, create)
    print("replicated", len(data), book["calls"], dict(masked), flush=True)
    return result


def census(create=False):
    """Exact finite-domain oracle. Only available after measurement is closed."""
    data, truth, book = read_replica()
    results = {}
    with Machine() as m:
        for k, p in data.items():
            d = Domain(p["schema"])
            if d.size > MAX_ENUM:
                continue
            m.mount(p["programs"])
            errors = []
            for i in range(d.size):
                x = d.at(i)
                check(d.rank(x) == i, "bad enumeration")
                state = reading([out for out, _ in m.compare(x)])
                check(state != "unknown", "unreadable exhaustive comparison " + k)
                if state == "conflict":
                    errors.append(i)
            results[k] = dict(size=d.size, errors=errors)
            if len(results) % 4 == 0:
                print("enumerated", len(results), m.count, flush=True)
    result = dict(calls=m.count, results=results)
    freeze("census", result, create)
    verify_census(data, truth, book)
    return result


def verify_census(data, truth, book):
    from .verify import flattened

    full = load(DIR / "census.json")
    ranks = full["results"]
    check(
        set(ranks) == {k for k, p in data.items() if Domain(p["schema"]).size <= MAX_ENUM},
        "partial census",
    )
    check(full["calls"] == sum(v["size"] * 4 for v in ranks.values()), "wrong census count")
    for t in book["items"]:
        key = t["id"]
        if key not in ranks:
            continue
        dom = Domain(data[key]["schema"])
        row = ranks[key]
        wrong = set(row["errors"])
        check(
            row["size"] == dom.size
            and row["errors"] == sorted(wrong)
            and all(0 <= i < dom.size for i in wrong),
            "bad census ranks",
        )
        label = truth["labels"][key]
        check(label["valid"] == (not wrong), "census disputes label " + key)
        if wrong:
            check(dom.rank(label["witness"]) in wrong, "witness not found")
        for c in flattened(t):
            check(
                c["state"] == ("conflict" if dom.rank(c["x"]) in wrong else "same"),
                "census disputes observation " + key,
            )
    return ranks


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("lock", "run", "verify", "census"))
    parser.add_argument("--execute", action="store_true")
    parser.add_argument("--freeze", action="store_true")
    args = parser.parse_args()
    if args.action == "verify":
        verify(args.execute, args.freeze)
    elif args.action == "census":
        census(args.freeze)
    else:
        {"lock": lock, "run": run}[args.action]()
