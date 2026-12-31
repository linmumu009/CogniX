"""Exploratory only. Reprice more local tests and transfer experiments across paired versions."""

from collections import Counter, defaultdict

from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.premises import ledger
from decision_agent.model import parse_json
from discovery.record import encode
from . import evidence, rotation
from .history import HERE

FILE = HERE / "reach.json"
LIMITS = (3, 6, 12, 24, 48, 96, 192, 300)


def first_error(inputs, bad):
    return next((n for n, item in enumerate(inputs, 1) if encode(item["input"]) in bad), 0)


def test_order(search, bad, skip, expected, policy):
    """Reuse the original prefixes. Unreachable problems still consume the entire budget."""
    domain = {encode(p["input"]) for p in search.candidates}
    check(domain == skip, "inconsistent generator")
    times = []
    for seed, prefix in enumerate(expected):
        if prefix or not (bad & domain):
            rank = prefix
        else:
            order = search.choose(policy, len(domain), seed=seed)
            check(len(order) == len(domain), "truncated order")
            rank = first_error(order, bad)
            check(rank > 6, "changed prefix")
        times.append(rank)
    return times


def summarize(entries, seeds):
    out = defaultdict(dict)
    for k in ("fixed", "local"):
        for n in LIMITS:
            values = []
            for seed in range(seeds):
                stats = Counter()
                for row in entries.values():
                    rank = row[k][seed]
                    found = 0 < rank <= n
                    spent = min(row["size"], n, 3 * ((rank + 2) // 3) if found else n)
                    stats.update(
                        found=int(found),
                        measured=spent,
                        consult_if_clear=int(not found),
                        cells=2 * spent + 6 * int(found),
                    )
                values.append(stats)
            out[k][str(n)] = {
                metric: dict(
                    total=sum(z[metric] for z in values),
                    low=min(z[metric] for z in values),
                    high=max(z[metric] for z in values),
                    original=values[0][metric],
                )
                for metric in values[0]
            }
    return out


def exchange(rows, groups):
    siblings = defaultdict(dict)
    for row in rows.values():
        t = row["trial"]
        siblings[t["task"]][t["origin"]] = row
    results = {}
    for task, x in siblings.items():
        if "paired-b" not in x:
            continue
        target = x["paired-b"]["trial"]["key"]
        group = groups[task]
        observation = group["observations"][group["versions"][target]["start"]]
        check(not observation["unknown"] and observation["errors"], "target not measured")
        bad = {encode(group["inputs"][i]) for i in observation["errors"]}
        entry = {}
        for origin, row in x.items():
            _, suggestions = evidence.initial_search(row, evidence.editions(row)["start"])
            # Only the inputs are portable. Never reuse an anchor, proof or repair.
            available = {encode(v) for v in group["inputs"]}
            check(all(encode(p["input"]) in available for p in suggestions), "not observed")
            entry[origin] = dict(
                case=row["trial"]["key"], n=len(suggestions), first=first_error(suggestions, bad)
            )
        results[task] = entry
    summary = {}
    for origin in ("paired-b", "paired-a", "live"):
        cases = [v[origin] for v in results.values() if origin in v]
        summary[origin] = dict(
            tasks=len(cases),
            inputs=sum(i["n"] for i in cases),
            hit={str(n): sum(0 < i["first"] <= n for i in cases) for n in (1, 3, 6)},
        )
    return {"by_task": results, "summary": summary}


def run(create=False, tables=False):
    groups = evidence.read()
    rows = evidence.starts(ledger.records())
    spins = parse_json(rotation.ROTATIONS.read_text("utf8"))
    if tables:
        check(not create, "cannot recreate without ranks")
        orders = parse_json(FILE.read_text("utf8"))["orders"]
    else:
        orders = {}
        for key, row in rows.items():
            g = groups[row["trial"]["task"]]
            search, _ = evidence.initial_search(row, evidence.editions(row)["start"])
            domain = {encode(g["inputs"][i]) for i in g["sources"]["machine"]}
            ref = g["observations"][g["versions"][key]["start"]]
            check(not ref["unknown"], "unknown measurement")
            bad = {encode(g["inputs"][i]) for i in ref["errors"]}
            orders[key] = {
                "size": len(domain),
                **{
                    k: test_order(search, bad, domain, spins["trials"][key]["times"][k], k)
                    for k in ("fixed", "local")
                },
            }
    check(max(s["size"] for s in orders.values()) <= max(LIMITS), "pool larger than comparison")
    data = dict(
        matrix=text_hash(evidence.MATRIX),
        rotation=text_hash(rotation.ROTATIONS),
        orders=orders,
        budget=summarize(orders, rotation.SEEDS),
        seeds=rotation.SEEDS,
        exchange=exchange(rows, groups),
    )
    publish_or_check(FILE, data, create)
    print(data["exchange"]["summary"])
    for k, v in data["budget"].items():
        print(
            k,
            {
                n: (t["found"]["total"] / rotation.SEEDS, t["measured"]["total"] / rotation.SEEDS)
                for n, t in v.items()
            },
        )


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    run(p.parse_args().create)
