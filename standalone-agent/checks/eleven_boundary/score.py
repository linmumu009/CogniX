"""Independent graded retest of already released versions. Never changes a delivery."""
from __future__ import annotations
from collections import Counter
from dataclasses import replace
from fractions import Fraction

from checks.eleven.services import reference
from checks.eleven_extra.score import FILE as EARLIER
from checks.engineering.ledger import check
from checks.engineering_v8 import browser
from checks.green_review.engines import same_cell
from deliberation.choice import Offer
from deliberation.loop import Forecast, observed, investigate
from deliberation.work import Bench, ENTRY, API
from discovery.record import digest, load, save, encode
from integrated_agent.runtime import Runtime, probe

from .campaign import ARMS, HERE, PICKS, fixtures, frozen, panel, picks
from .selection import RULES

FILE = HERE / "results.json"


def assess(rt, v8, d, xs, versions, primary, chosen):
    """Confirm the exact QuickJS observation, including where both might be wrong."""
    inputs = [probe(API, x) for x in xs]
    targets = [[observed(reference(d.name, m, x)) for x in xs] for m in (0, 1)]
    table = {}
    for k, f in versions.items():
        compiled = rt.compile(f, [ENTRY])
        actual = rt.run(compiled, inputs)
        check(len(actual) == 256 and actual[:128] == primary["cells"][k], "changed JS output")
        chrome = v8(
            compiled,
            {str(i): same_cell(p, y) for i, (p, y) in enumerate(zip(inputs, actual, strict=True))},
        )
        disagree = {i: s for i, s in chrome.items() if s != "pass"}
        confirmations = {}
        for m in (0, 1):
            if k not in chosen[m]:
                continue
            bad = [i for i in range(256) if actual[i] != targets[m][i]]
            flags = v8(compiled, {str(i): same_cell(inputs[i], targets[m][i]) for i in bad})
            confirmations[str(m)] = flags
        table[k] = dict(tail=actual[128:], disagree=disagree, mismatch=confirmations)
    return table


def confirm(d, m, point, version, forecast, rerun):
    one = replace(d.task(m), offers=(Offer(point),))
    known = tuple(observed(r["output"]) for r in one.public)

    def lookup(x):
        check(x == point or x == one.public[0]["input"], "outside approved check")
        return one.source, reference(d.name, m, x)

    f = Forecast(version, known, (forecast,))
    return investigate(one, [f], "coverage", 1, lookup, rerun)


def confirm_selected(d, xs, primary, read):
    receipts = {}
    for key, choice in primary["plans"].items():
        selected = []
        for block in choice["selection"]:
            for rule in RULES:
                i = block[rule]
                version = choice["version"]
                result = confirm(
                    d, int(key[-1]), xs[i], version, primary["cells"][version][i], read
                )
                selected.append(dict(index=i, rule=rule, check=digest(result)))
        receipts[key] = selected
    return receipts


def errors(cells, target, ratings, mode):
    valid = []
    invalid = []
    uncertain = []
    for i, (c, y) in enumerate(zip(cells, target, strict=True)):
        cmp = ratings["mismatch"].get(str(mode), {}).get(str(i))
        if (
            str(i) in ratings["disagree"]
            or (c.get("error") not in (None, "exception"))
            or (c != y and str(mode) in ratings["mismatch"] and cmp != "mismatch")
        ):
            uncertain.append(i)
        elif c != y:
            invalid.append(i)
        else:
            valid.append(i)
    return invalid, uncertain


def summarize(records, forecasts):
    old = load(EARLIER)["grades"]
    stats = {k: Counter() for k in ARMS}
    attribution = {k: {} for k in ARMS}
    examples = {}
    by_case = {}
    for d, files, original, related in fixtures():
        name = d.name
        points = panel(d)
        p = forecasts[name]
        check(
            set(files) == set(records[name]["table"]) == set(p["cells"]), "different candidate set"
        )
        check(picks(d, points[:128], original, related, p["cells"]) == p, "incorrect preselection")
        tab = records[name]["table"]
        actual = {k: p["cells"][k] + v["tail"] for k, v in tab.items()}
        check(all(len(x) == 256 for x in actual.values()), "missing inputs")
        expected = [[observed(reference(name, m, x)) for x in points] for m in (0, 1)]
        index = {encode(x): i for i, x in enumerate(points[:128])}

        def again(key, pair):
            return [old[name][key]["cells"][0], actual[key][index[encode(pair[1])]]]

        check(
            confirm_selected(d, points, p, again) == records[name]["receipts"], "unmatched retest"
        )
        for tag, info in p["plans"].items():
            arm, m = tag.split("-")
            m = int(m)
            key = info["version"]
            result = {k: errors(v, expected[m], tab[k], m) for k, v in actual.items()}
            bad, uncertain = result[key]
            previous = old[name][key]["configs"][m]
            initial_bad = any(i < 31 for i in previous["quick"] + previous["v8"])
            grades = stats[arm]
            sub = attribution[arm].setdefault(name, Counter())
            all_bad = [
                i
                for i in bad
                if all(i in result[v][0] and actual[v][i] == actual[key][i] for v in original)
            ]
            id = f"{name}-{m}-{arm}"
            if bad:
                shortest = min(bad, key=lambda i: (len(encode(points[i])), digest(points[i])))
                examples[id] = dict(
                    index=shortest,
                    input=points[shortest],
                    expected=expected[m][shortest],
                    observed=actual[key][shortest],
                    agreed=shortest in all_bad,
                )
            good = [k for k in original if result[k] == ([], [])]
            record = dict(
                version=key,
                wrong=bad,
                unclear=uncertain,
                shared=all_bad,
                passing=good,
                initial_bad=initial_bad,
            )
            by_case[id] = record
            local = Counter(
                n=1,
                errors=len(bad),
                unclear=len(uncertain),
                shared=len(all_bad),
                new_ok=not bad and not uncertain,
                cumulative=not initial_bad and not bad and not uncertain,
                prefix_escaped=not initial_bad and bool(bad),
                heldout_ok=not any(i >= 128 for i in bad + uncertain),
                alternative=bool(good),
                joint_pass=any(old[name][k]["configs"][m]["ok"] for k in good),
            )
            for start, block in enumerate(info["selection"]):
                trials = set(range(16 * start, 16 * (start + 1)))
                yes = trials.intersection(bad)
                local.update(blocks=1, opportunities=bool(yes), random=Fraction(len(yes), 16))
                for rule, i in block.items():
                    check(i in trials, "selected an input outside the block")
                    local[rule] += int(i in bad)
                    local[rule + "_shared"] += int(i in all_bad)
            grades.update(local)
            sub.update(local)
    for arm, totals in stats.items():
        for other in RULES:
            for base in RULES:
                if base == other:
                    continue
                diff = totals[other] - totals[base]
                vals = [diff - x[other] + x[base] for x in attribution[arm].values()]
                totals[f"{other}_vs_{base}"] = [min(vals), max(vals)]
        for c in [totals, *attribution[arm].values()]:
            c["random"] = str(c["random"])
    return dict(summary=stats, by_task=attribution, examples=examples, cases=by_case)


def score(create):
    frozen()
    check(not create or not FILE.exists(), "already evaluated")
    planned = load(PICKS)
    rt = Runtime()
    all_records = {}
    with browser() as (version, v8):
        for d, files, original, related in fixtures():
            points = panel(d)
            p = planned[d.name]
            check(picks(d, points[:128], original, related, p["cells"]) == p, "choices changed")
            bench = Bench(d.task(0), rt)
            bench.versions = files
            receipts = confirm_selected(d, points, p, bench.read)
            chosen = [{related[f"{arm}-{m}"]["version"] for arm in ARMS} for m in (0, 1)]
            table = assess(rt, v8, d, points, files, p, chosen)
            all_records[d.name] = dict(receipts=receipts, table=table)
            print(d.name, len(files), flush=True)
    result = dict(choices=digest(planned), groups=all_records, **summarize(all_records, planned))
    if create:
        save(FILE, dict(result, chrome=version))
    else:
        old = load(FILE)
        old.pop("chrome")
        check(digest(result) == digest(old), "different boundary assessment")
    print(encode(result["summary"]))


def verify():
    frozen()
    planned = load(PICKS)
    result = load(FILE)
    check(
        result["choices"] == digest(planned) and set(result["groups"]) == set(planned),
        "incorrect scope",
    )
    for k, v in summarize(result["groups"], planned).items():
        check(digest(result[k]) == digest(v), "outdated boundary report")
    return result["summary"]
