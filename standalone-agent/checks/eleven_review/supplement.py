"""Validate the separate, post-outcome study without executing model code."""

from __future__ import annotations
from dataclasses import replace

from challenge_agent.ideas import proposals, remaining_split, splice
from checks.engineering.ledger import check
from checks.eleven.campaign import archive, schedule
from checks.eleven.services import reference
from checks.eleven_extra import campaign as campaign
from checks.eleven_extra.fresh import fresh
from checks.eleven_extra.score import aggregate, FILE
from deliberation.loop import Offer, observed, investigate
from deliberation.work import module
from discovery.record import digest, encode, load
from engineering.workspace import revision

from .analysis import checked
from .audit import check_delivery


def same(a, b, why):
    check(encode(a) == encode(b), why)


def verify_scores(grade, versions, original, domain):
    """Recreate QuickJS error flags and check V8 accounting, including the split at 31."""
    check(set(grade) == set(versions), "omitted or unknown program")
    prefix = domain.public + domain.menu
    old = prefix + domain.holdout
    tail = tuple(fresh(domain))
    check(len(set(map(encode, old + tail))) == 47, "reused test")
    for mode in (0, 1):
        expected = [observed(reference(domain.name, mode, x)) for x in old + tail]
        for key, v in grade.items():
            c = v["configs"][mode]
            check(not v["invalid"], "unexpected invalid program")
            cells = v["cells"]
            misses = [
                i
                for i, (a, b) in enumerate(zip(cells, expected, strict=True))
                if encode(a) != encode(b)
            ]
            check(
                c["quick"] == misses
                and c["expected"] == digest(expected[:31])
                and c["extra_expected"] == digest(expected[:15] + expected[31:])
                and c["v8"] == sorted(map(int, c["status"]))
                and all(0 <= i < 47 for i in c["v8"])
                and c["ok"] == (not misses and not c["v8"]),
                "wrong supplemental grade",
            )
            if key in original:
                same(cells[:31], original[key]["cells"], "changed initial observations")
                same(
                    [i for i in c["v8"] if i < 31],
                    original[key]["configs"][mode]["v8"],
                    "changed original Chrome grade",
                )


def path(row, d, mode, full, initial, versions):
    task = d.task(mode)
    grant = campaign.grant(d, mode)
    include = [i for i in range(len(full)) if i != row["drop"]]
    slate = [full[i] for i in include]
    bodies = [initial[i] for i in include]
    check(row["slate"] == [f.version for f in slate], "wrong slate")
    trace = []

    def emit(kind, record):
        trace.append([kind, digest(record)])

    def replay(t, rows, budget, lookup, policy):
        cols = {encode(o.point): i for i, o in enumerate(t.offers)}
        forecasts = {f.version: f for f in rows}

        def rerun(version, points):
            f = forecasts[version]
            return [f.public[0], f.cells[cols[encode(points[1])]]]

        return investigate(t, rows, policy, budget, lookup, rerun, emit)

    decision = replay(task, slate, 3, d.lookup(mode), "dispute")
    same(decision, row["initial"], "unexpected prefix")
    emit("scope", dict(task=task.binding(), forecasts=decision["forecasts"]))
    active = list(decision["live"])
    credit = decision["remaining"]
    asked = [s["plan"]["index"] for s in decision["steps"]]
    answers = list(decision["evidence"])
    extras = iter(row["events"])

    def leader():
        return slate[active[0]].version if active else None

    def observe(intent, offer, forecasts, lookup):
        nonlocal active, credit
        item = next(extras, None)
        check(item is not None, "missing follow-up")
        same(item["intent"], intent, "changed follow-up")
        emit("intent", intent)
        result = replay(replace(task, offers=(offer,)), forecasts, offer.cost, lookup, "coverage")
        same(result, item["check"], "unexpected evidence")
        check(not result["held"] and result["remaining"] == 0, "unconfirmed inquiry")
        credit -= offer.cost
        active = [active[i] for i in result["live"]]
        answers.extend(result["evidence"])

    chosen = {"dispute": leader()}
    while active and credit:
        question = remaining_split(slate, decision["initial"], asked, task.offers, credit)
        if question is None:
            break
        k = question["index"]
        offer = task.offers[k]
        predictions = [replace(slate[i], cells=(slate[i].cells[k],)) for i in active]
        observe(
            dict(kind="residual", cost=offer.cost, **question), offer, predictions, d.lookup(mode)
        )
        asked.append(k)
    chosen["residual"] = leader()
    generated = []
    if grant and len(active) > 1 and credit >= 2:
        field, prefix, permit, reader = grant
        generated = list(proposals(task.public, [bodies[i] for i in active], field, prefix, permit))
    check(row["extra_cells"] == len(generated) * len(active), "extra forecast volume")
    extended = task
    if len(asked) < len(row["acquired"]):
        check(grant and generated and credit >= 2, "unlicensed expansion")
        event = row["events"][-1]
        intent = event["intent"]
        same(intent["menu"], generated, "fabricated input")
        k = intent["index"]
        check(0 <= k < len(generated) and permit(generated[k]), "unauthorized probe")
        offer = Offer(generated[k], 2)
        # Only the selected cells are archived. Checking maximality over the
        # other projected inputs requires the separate runtime replay.
        cells = event["check"]["steps"][0]["predictions"]
        forecasts = [replace(slate[i], cells=(c,)) for i, c in zip(active, cells, strict=True)]
        split = remaining_split(forecasts, range(len(active)), [], [offer], credit)
        check(split is not None, "no difference")
        split["index"] = k
        observe(
            dict(
                kind="expanded", menu=generated, cost=2, predictions=intent["predictions"], **split
            ),
            offer,
            forecasts,
            reader,
        )
        extended = replace(task, offers=task.offers + (offer,))
    check(
        next(extras, None) is None and 3 - credit == row["spent"] and credit >= 0,
        "extra or unpaid inquiry",
    )
    same(trace, row["log"], "stale control log")
    check(extended.binding() == row["scope"] and not row["held"], "changed scope")
    same(answers, row["acquired"], "unbound answers")
    chosen["expanded"] = candidate = leader()
    attempts = iter(row["attempts"])
    if not candidate and answers:
        for body, idea in splice(bodies):
            trial = next(attempts, None)
            check(trial and trial["body"] == body and trial["idea"] == idea, "wrong mutation")
            key = revision(module(body))
            versions[key] = module(body)
            (test,) = trial["checks"]
            expected = [observed(r["output"]) for r in [*task.public, *answers]]
            check(
                key == test["version"]
                and test["passed"] == (encode(test["cells"]) == encode(expected)),
                "unchecked repair",
            )
            if test["passed"]:
                candidate = key
                break
    check(next(attempts, None) is None, "unplanned repairs")
    chosen["combined"] = candidate
    same(chosen, row["choices"], "different decision")
    check_delivery(
        extended,
        dict(delivery=row["delivery"], version=candidate, decision=dict(evidence=answers)),
        versions,
        "",
    )


def validate(rows=None, result=None):
    campaign.check_seal()
    data = archive()
    primary = checked(data)
    rows = load(campaign.RESULT) if rows is None else rows
    result = load(FILE) if result is None else result
    check(result["paths"] == digest(rows), "scores from a different run")
    grades = result["grades"]
    check(set(grades) == set(primary), "missing task")
    paths = iter(rows)
    for item, (d, m, _) in zip(data["items"], schedule(), strict=True):
        drafts, full = campaign.sources(data, item)
        if m == 0:
            versions = {revision(module(b)): module(b) for b in drafts}
        for drop in [None, *range(len(drafts))]:
            row = next(paths)
            check(
                (row["name"], row["mode"], row["drop"]) == (d.name, m, drop),
                "unpaired supplemental path",
            )
            if drop is None:
                same(row["initial"], item["paths"]["dispute"]["decision"], "mismatched prefix")
            path(row, d, m, full, drafts, versions)
        if m == 1:
            verify_scores(grades[d.name], versions, primary[d.name], d)
    check(next(paths, None) is None, "extra path")
    for k, val in aggregate(rows, grades).items():
        same(val, result[k], "wrong denominator or outcome")
    return result["summary"]


if __name__ == "__main__":
    print(encode(validate()))
