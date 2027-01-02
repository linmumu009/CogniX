"""Dry run the registered procedure, including a paid-receipt restart. No model connection."""
from pathlib import Path
from tempfile import TemporaryDirectory
from concurrent.futures import ThreadPoolExecutor
from crossover.ledger import Ledger
from discovery.record import digest, load, encode
from fieldtrial.workspace import run_probes
from integrated_agent.runtime import Runtime, probe
from .observations import interpret
from .campaign import execute, accounts
from .design import HERE, TASKS, CAP, MODELS, bank, prior, schedule, settings, check
from .loop import Trial, masked


def boundaries(cases):
    def one(case):
        k = case.task
        spec = load(TASKS[k[0]] / "authority.json")[k]
        outcomes = []
        for want, points in ((True, spec["yes"]), (False, spec["no"])):
            for x in points:
                got, reason = interpret(k, encode(x))
                check((reason is None) == want, "parameter " + k)
                outcomes.append((want, x))
        raw = Runtime().run(case.public["files"], [probe(spec["valid"], x) for _, x in outcomes])
        check(
            all(
                r.get("value", {}).get("result") is want
                for (want, _), r in zip(outcomes, raw, strict=True)
            ),
            "JS validator " + k,
        )
        return len(outcomes)

    with ThreadPoolExecutor(4) as pool:
        return sum(pool.map(one, [t for t in cases.values() if t.tools]))


def history_check(cases):
    """Verify every carried reading against the original code. Never use another trajectory."""

    def one(row):
        c = cases[row["task"]]
        n = 0
        for e in row["events"]:
            if e["kind"] != "read":
                continue
            check(
                e["reference"] == digest([c.public["api"], c.tools])
                and e["version"] == digest(c.public["files"]),
                "prior source",
            )
            readings = [q for q in e["receipts"] if "readings" in q]
            for q in e["receipts"]:
                if "readings" not in q:
                    check(interpret(c.task, q["input"])[1] is not None, "missing observation")
            if readings:
                fresh = run_probes(
                    c.public, c.tools, c.public["files"], [{"input": q["input"]} for q in readings]
                )
                check(fresh == readings, "different archived result")
                n += len(readings)
        return n

    with ThreadPoolExecutor(4) as pool:
        return sum(pool.map(one, prior().values()))


def synthetic(model, data, mode):
    return dict(
        data=data,
        input=40,
        output=160,
        tokens=200,
        cached=0,
        ms=1,
        echo="high" if mode == "default" else mode,
        reported=model,
        items=int(mode != "none"),
        reasoning={"default": 125, "none": 0, "low": 25}[mode],
    )


def full():
    groups = schedule()
    cases = bank()
    old = prior()
    validators = boundaries(cases)
    restored = history_check(cases)
    print("boundaries", validators, "historical readings", restored, flush=True)
    anchors = load(HERE.parent / "fieldtrial/anchor/private.json")

    def fake(m, route, q):
        check(route == "offline", "unexpected dispatch")
        p = q["text"]
        task = next(k for k, c in cases.items() if encode(c.public["goal"]) in p)
        if task in anchors:
            data = dict(action="submit", content=anchors[task]["reference"]["target.js"])
        elif q["name"] == "investigate" or "inputs" in q["schema"]["properties"]:
            demo = load(TASKS[task[0]] / "authority.json")[task]["yes"]
            if q["name"] == "investigate":
                data = dict(inputs=[encode(demo[0]), "false", encode(demo[1])])
            else:
                data = dict(action="probe", inputs=[encode(demo[-1])], content="")
        else:
            data = dict(action="keep", content="")
        return synthetic(m, data, q["effort"])

    with TemporaryDirectory(prefix="feedback-dry-") as tmp:
        root = Path(tmp)
        dest = root / "groups"
        dest.mkdir()
        book = Ledger(root, "synthetic", {m: "offline" for m in MODELS}, CAP, transport=fake)
        gate_path = root / "choice.json"
        cal = execute(book, groups, cases, dest, first_only=True, gate_path=gate_path)
        gate = settings(groups[:18], cal)
        check(all(v["alternate"] == "none" for v in gate["decision"].values()), "bad calibration")
        results = execute(book, groups, cases, dest)
        n = len(accounts(groups, results))
        endpoints = masked(groups, results)
        check(n == book.count and n <= CAP and len(endpoints) == 552, "unaccounted activity")

        def no_send(*args):
            raise ValueError("unexpected repeat")

        reopened = Ledger(root, "synthetic", book.routes, CAP, transport=no_send)
        for idx in (0, 18, 66, 114):
            g = groups[idx]

            def reuse(key, turn, q):
                return reopened.ask(dict(id=key, model=g["model"]), turn, q)

            rebuilt = Trial(g, cases[g["task"]], gate, reuse, old).run()
            check(rebuilt["calls"] == results[idx]["calls"], "different restart")
        check(all(r["base"]["used"] == 3 for r in results[18:114]), "third opportunity")
        check(all(v["op"] == "submit" for v in endpoints), "wrong starting or draft behavior")
        print("simulation", n, "debits", len(endpoints), "endpoints, 4 restarts, no real requests")


if __name__ == "__main__":
    full()
