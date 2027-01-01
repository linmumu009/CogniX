"""One optional, separately metered attempt to falsify a staged JS answer."""

from __future__ import annotations

from argparse import ArgumentParser
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory

from challenge_agent.agent import follow
from deliberation.choice import Offer, distance, features
from deliberation.loop import Forecast, Task, eligible, investigate
from deliberation.work import Bench, module
from discovery.record import digest, encode, load, save
from engineering.workspace import revision

RULES = ("stop", "coverage", "neighbor")


def context(task, preview):
    first = preview["initial"]
    if first["binding"] != task.binding():
        raise ValueError("preview from a different contract")
    events = [first] + [e["check"] for e in preview["events"]]
    steps = [s for e in events for s in e["steps"]]
    credit = first["budget"] - sum(s["price"] for s in steps)
    if credit < 0 or first["budget"] - credit != preview["spent"]:
        raise ValueError("inconsistent inquiry balance")
    approved = {encode(o.point): o.cost for o in task.offers}
    amendments = []
    asked = set()
    counterexample = None
    for s in steps:
        point = s["input"]
        k = encode(point)
        if k in asked or s["price"] != approved.get(k, 2):
            raise ValueError("duplicate or mispriced input")
        if k not in approved:
            amendments.append(Offer(point, 2))
        asked.add(k)
        if s.get("retracted"):
            counterexample = point
    expanded = replace(task, offers=task.offers + tuple(amendments))
    if expanded.binding() != preview["scope"] or len(amendments) > 1:
        raise ValueError("changed inquiry scope")
    if encode(preview["acquired"]) != encode([r for e in events for r in e["evidence"]]):
        raise ValueError("detached evidence")
    affordable = [
        i for i, o in enumerate(task.offers) if o.cost <= credit and encode(o.point) not in asked
    ]
    return expanded, credit, affordable, counterexample


def plan(task, preview, rule):
    if rule not in RULES:
        raise ValueError("unknown review rule")
    expanded, credit, menu, last = context(task, preview)
    key = preview["choices"]["combined"]
    info = dict(
        rule=rule, credit=credit, version=key, menu=menu, anchor=last, index=None, available={}
    )
    if not key or preview["held"]:
        return expanded, dict(info, reason="already_held")
    if rule == "stop" or not menu:
        return expanded, dict(info, reason="stop" if rule == "stop" else "no_budget")
    previous = [set(features(r["input"])) for r in [*task.public, *preview["acquired"]]]
    close = rule == "neighbor" and last is not None
    ranking = []
    for i in menu:
        o = task.offers[i]
        shape = set(features(o.point))
        if close:
            value = 1 - distance(shape, set(features(last)))
            rank = (value / o.cost, -o.cost, digest(o.point))
        else:
            value = min(distance(shape, s) for s in previous)
            rank = (value / o.cost, value, -o.cost, digest(o.point))
        info["available"][str(i)] = str(value / o.cost)
        ranking.append((rank, i))
    return expanded, dict(info, index=max(ranking)[1], reason="neighbor" if close else "coverage")


def review(task, drafts, preview, rule, lookup, target, *, runtime=None, emit=None):
    """Only accepts a trusted in-process preview. No extension privileges are used."""
    expanded, why = plan(task, preview, rule)
    key = why["version"]
    result = dict(plan=why, check=None, delivery=None, chosen=None, cost=0)
    if why["reason"] == "already_held":
        return result
    bodies = [*drafts, *(a["body"] for a in preview["attempts"])]
    files = {revision(module(b)): module(b) for b in bodies}
    bench = Bench(expanded, runtime)
    bench.versions = files
    original = preview["delivery"]
    if (
        not original
        or not original["submitted"]
        or original["version"] != key
        or key not in files
        or bench.ticket(preview["acquired"]).binding() != original["ticket"]
    ):
        raise ValueError("unverified preview")
    if why["index"] is None:
        return dict(result, chosen=key)
    offer = task.offers[why["index"]]
    if emit:
        emit("review", why)
    values = bench.read(key, [r["input"] for r in task.public] + [offer.point])
    forecast = Forecast(key, tuple(values[:-1]), (values[-1],))
    if not eligible(task, forecast):
        return dict(result, reason="changed_public")
    step = investigate(
        replace(task, offers=(offer,)), [forecast], "coverage", offer.cost, lookup, bench.read, emit
    )
    result.update(check=step, cost=offer.cost)
    if step["chosen"] == key and not step["held"]:
        receipt = bench.deliver(target, key, preview["acquired"] + step["evidence"])
        result["delivery"] = receipt
        if receipt["submitted"]:
            result["chosen"] = key
    return result


def run(data, folder, rule):
    """Run the complete staged pipeline from an authorized local job, never a saved preview."""
    task = Task(
        data["text"],
        tuple(data["public"]),
        tuple(Offer(r["input"], r["cost"]) for r in data["questions"]),
        data["source"],
    )
    base = {encode(r["input"]): r["output"] for r in [*data["public"], *data["questions"]]}
    extension = None

    def lookup(x):
        return task.source, base[encode(x)]

    if "extension" in data:
        entry = data["extension"]
        table = {encode(r["input"]): r["output"] for r in entry["allowed"]}
        if len(table) != len(entry["allowed"]) or set(table) & set(base):
            raise ValueError("overlapping extension")

        def extra(x):
            if encode(x) == encode(task.public[0]["input"]):
                return lookup(x)
            return task.source, table[encode(x)]

        extension = (entry["field"], entry.get("prefix", ""), lambda x: encode(x) in table, extra)
    folder.mkdir(parents=True, exist_ok=False)

    def emit(event, record):
        with (folder / "steps.jsonl").open("a", encoding="utf8") as f:
            f.write(encode(dict(event=event, record=record)) + "\n")

    bench = Bench(task)
    drafts = data["drafts"]
    slate = bench.predict(drafts)
    # A preview is never exposed as the released workspace.
    with TemporaryDirectory(prefix="preview-") as tmp:
        preview = follow(
            task,
            drafts,
            slate,
            lookup,
            Path(tmp),
            runtime=bench.rt,
            budget=data["budget"],
            extension=extension,
            emit=emit,
        )
        result = review(task, drafts, preview, rule, lookup, folder, runtime=bench.rt, emit=emit)
        if result["chosen"] and not result["delivery"]:
            expanded, *_ = context(task, preview)
            final = Bench(expanded, bench.rt)
            entries = [*drafts, *(a["body"] for a in preview["attempts"])]
            final.versions = {revision(module(b)): module(b) for b in entries}
            result["delivery"] = final.deliver(folder, result["chosen"], preview["acquired"])
            if not result["delivery"]["submitted"]:
                result["chosen"] = None
    output = dict(preview=preview, review=result, spent=preview["spent"] + result["cost"])
    save(folder / "result.json", output)
    return output


if __name__ == "__main__":
    parser = ArgumentParser(description="Optional final check of a limited migration job. Offline.")
    parser.add_argument("job", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--rule", choices=RULES, default="neighbor")
    args = parser.parse_args()
    result = run(load(args.job), args.out, args.rule)
    print("spent", result["spent"], "review", result["review"]["plan"]["reason"])
    if not result["review"]["chosen"]:
        print("held")
        raise SystemExit(1)
    print("verified on observed calls", args.out / "src-copy" / "port.js")
