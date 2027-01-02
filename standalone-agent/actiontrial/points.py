"""Trace every terminal observation to its input. Aggregate failure cannot label a single point."""
from concurrent.futures import ThreadPoolExecutor

from discovery.record import digest, load, save, encode
from engineering.runner import run_tests
from fieldtrial.workspace import cell
from integrated_agent.runtime import Runtime, probe
from .analysis import inputs
from .design import BATCH, bank, check
from .evidence import canonical
from .wire import inspect


def ledger(grades, measure=run_tests):
    _, records, _ = inputs()
    proposals = {v["id"]: v for r in records for v in r["rows"]}
    cases = bank()

    def one(trace):
        subject = trace["id"]
        row = proposals[subject]
        check(trace["version"] == digest(row["files"]), "different final program")
        case = cases[trace["task"]]
        source = trace["source"]
        ordered = []
        for event in row["events"]:
            if event["kind"] != "read":
                continue
            for rec in event["receipts"]:
                x, problem, _ = inspect(case.task, rec["input"])
                values = {
                    k: v["result"] for k, v in rec.get("readings", {}).items() if "result" in v
                }
                if not problem and source in values and "candidate" in values:
                    ordered.append((x, values))
        check(len(ordered) == len(trace["points"]), "observation alignment")
        if not ordered:
            return subject, []
        outcomes = Runtime().run(row["files"], [probe(case.public["api"], x) for x, _ in ordered])
        points = []
        tests = {}
        for (x, values), raw, prior in zip(ordered, outcomes, trace["points"], strict=True):
            value = cell(raw)
            check("result" in value and digest(x) == prior["point"], "observation missing")
            final = value["result"]
            start = values["candidate"]
            target = values[source]
            check(
                (canonical(start) != canonical(target)) == prior["before"]
                and (canonical(final) != canonical(target)) == prior["after"],
                "wrong point attribution",
            )
            points.append(
                dict(
                    point=digest(x),
                    argument=x,
                    source=source,
                    start=start,
                    target=target,
                    final=final,
                    before=prior["before"],
                    after=prior["after"],
                )
            )
            # Compare the exact observed value in a second test harness, one isolated runtime per input.
            tests[str(len(tests))] = (
                "const x=JSON.parse(" + encode(encode(x)) + ");"
                "const actual=((load,x)=>{" + case.public["api"] + "})(load,x);"
                "return same(actual,JSON.parse(" + encode(encode(final)) + "));"
            )
        verdict = measure(row["files"], tests)
        check(
            verdict.keys() == tests.keys() and set(verdict.values()) == {"pass"},
            "different isolated reading",
        )
        return subject, points

    if measure is run_tests:
        with ThreadPoolExecutor(4) as pool:
            return dict(pool.map(one, grades))
    return dict(map(one, grades))


def verify(values):
    trace = next(v for k, v in values.items() if k.startswith("60653590d"))
    check(
        [(v["argument"]["sample"], v["start"], v["target"], v["final"]) for v in trace]
        == [
            (4607.5, False, False, False),
            (12351.5, True, False, False),
            (65509.5, True, False, True),
        ],
        "example drift",
    )
    print("terminal points", sum(map(len, values.values())), "partial repair confirmed")


if __name__ == "__main__":
    values = ledger(load(BATCH / "review.json")["observations"])
    verify(values)
    save(BATCH / "points.json", values)
