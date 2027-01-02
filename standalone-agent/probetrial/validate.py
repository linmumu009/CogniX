"""Offline eligibility checks and independent evidence. No selectors are consulted."""
from discovery.record import encode, load
from .agent import reading
from .catalog import HERE, fresh
from .domain import check, Domain
from .machine import Machine


def match(cell, target):
    return "value" in cell and encode(cell["value"]) == encode(target)


def certify(plans, labels):
    extra = load(HERE / "audit" / "extra.json")
    check(len(extra) == len({x["repo"] for x in labels.values()}) == 16, "repository coverage")
    check(len(plans) == len(labels) == 72, "candidate count")
    report = {}
    with Machine() as machine:
        for key, item in plans.items():
            label = labels[key]
            tests = extra[label["task"]]
            space = Domain(item["schema"])
            xs = item["public"] + item["prior"]
            check(
                len(tests) == 8
                and len({space.rank(x) for x in xs + [q["x"] for q in tests]}) == 14,
                "extra sample not independent",
            )
            machine.mount(item["programs"])
            found = []
            for i, x in enumerate(xs):
                raw = [r for r, _ in machine.compare(x)]
                state = reading(raw)
                check(
                    state == "same" or (i >= 3 and state == "conflict" and not label["valid"]),
                    "incorrect primary claim " + key,
                )
                if state == "conflict":
                    found.append(i)
            bad = []
            for j, t in enumerate(tests):
                raw = [r for r, _ in machine.compare(t["x"])]
                check(
                    match(raw[1], t["want"]) and match(raw[2], t["want"]),
                    "reader and independent author disagree " + key,
                )
                check(reading(raw) != "unknown", "inconclusive private probe " + key)
                if reading(raw) == "conflict":
                    bad.append(j)
            check(not bad or not label["valid"], "incorrect equivalent " + key)
            witness = None
            if not label["valid"]:
                point = label["witness"]
                check(space.rank(point) not in {space.rank(x) for x in xs}, "public witness")
                a, b, c, d = [r for r, _ in machine.compare(point)]
                check(reading([a, b, c, d]) == "conflict", "false witness " + key)
                witness = dict(candidate=a["value"], source=b["value"])
            report[key] = dict(prior=found, extra=bad, witness=witness)
    return dict(calls=machine.count, results=report)


if __name__ == "__main__":
    answer = certify(*fresh())
    print(
        "calibration cells",
        answer["calls"] // 4,
        "candidates, prior errors, independently confirmed",
        len(answer["results"]),
        sum(bool(v["prior"]) for v in answer["results"].values()),
        sum(bool(v["extra"]) for v in answer["results"].values()),
    )
