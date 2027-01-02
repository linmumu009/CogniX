"""Additional fixed-path diagnostics. No combination of replies from different paths."""
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor

from discovery.record import load, save, digest
from fieldtrial.workspace import cell
from integrated_agent.runtime import Runtime, probe
from .analysis import inputs, summarize
from .design import BATCH, bank, check
from .evidence import canonical, authorities
from .wire import inspect


def select(rows):
    arms = ["DF", "LF", "DR", "LR"]
    table = {
        a: summarize([r for r in rows if r["arm"] == a])
        for a in arms
        if any(r["arm"] == a for r in rows)
    }
    complete = not any(v["usage"]["tokens_missing"] for v in table.values())
    allowed = [a for a, v in table.items() if v["wrong"] <= table["DF"]["wrong"]]

    def order(a):
        v = table[a]
        return (
            -v["good"],
            v["usage"]["tokens"] if complete else 0,
            v["usage"]["requests"],
            arms.index(a),
        )

    return min(allowed, key=order)


def holdout(rows):
    groups = defaultdict(list)
    for row in rows:
        if row["panel"] == "a":
            groups[row["model"]].append(row)
    out = {}
    for m, samples in groups.items():
        winners = {}
        unseen = []
        for repo in sorted({x["repo"] for x in samples}):
            train = [x for x in samples if x["repo"] != repo]
            winners[repo] = select(train)
            test = [x for x in samples if x["repo"] == repo and x["arm"] == winners[repo]]
            check(len(test) == 2, "fold")
            unseen.extend(test)
        first = select([x for x in samples if x["rep"] == 1])
        again = [x for x in samples if x["arm"] == first and x["rep"] == 2]

        def summary(subset):
            v = summarize(subset)
            return dict(n=v["n"], good=v["good"], wrong=v["wrong"], held=v["held"], cost=v["usage"])

        out[m] = dict(by_repo=winners, unseen=summary(unseen), chosen=first, round2=summary(again))
    return out


def final_points(case, row):
    source = authorities()[case.task]
    out = dict(
        id=row["id"],
        task=case.task,
        arm=row["arm"],
        source=source,
        version=digest(row["files"]),
        points=[],
    )
    if not source:
        return out
    questions = []
    for e in row["events"]:
        if e["kind"] != "read":
            continue
        for r in e["receipts"]:
            x, why, _ = inspect(case.task, r["input"])
            if why is not None:
                continue
            values = {k: v["result"] for k, v in r["readings"].items() if "result" in v}
            if source not in values or "candidate" not in values:
                continue
            questions.append((x, values))
    if questions:
        runs = Runtime().run(row["files"], [probe(case.public["api"], x) for x, _ in questions])
        for (x, values), v in zip(questions, runs, strict=True):
            actual = cell(v)
            target = canonical(values[source])
            before = canonical(values["candidate"]) != target
            after = canonical(actual["result"]) != target if "result" in actual else None
            out["points"].append(dict(point=digest(x), before=before, after=after))
    return out


def review(rows):
    groups, records, scores = inputs()
    cases = bank()
    scores = {s["id"]: s for s in scores}
    jobs = [
        (cases[g["task"]], v)
        for g, r in zip(groups, records, strict=True)
        if g["task"][0] in "bh"
        for v in r["rows"]
        if v["op"] == "submit"
    ]
    with ThreadPoolExecutor(4) as pool:
        evidence = list(pool.map(lambda x: final_points(*x), jobs))
    for e in evidence:
        s = scores[e["id"]]
        check(s["version"] == e["version"], "wrong final version")
        points = e["points"]
        e.update(
            good=s["pass"],
            wrong=s["wrong"],
            unresolved=any(x["after"] is None for x in points),
            conflict=any(x["before"] for x in points),
            blocked=any(x["after"] is True for x in points),
            newly_wrong=any(not x["before"] and x["after"] is True for x in points),
            fixed_all=any(x["before"] for x in points) and all(x["after"] is False for x in points),
        )
    return dict(holdout=holdout(rows), observations=evidence)


if __name__ == "__main__":
    result = review(load(BATCH / "analysis.json")["rows"])
    save(BATCH / "review.json", result)
    print("reviewed", len(result["observations"]), "investigation deliveries")
