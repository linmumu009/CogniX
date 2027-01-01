"""Derive denominators from frozen paths. No score enters a choice."""
from __future__ import annotations

from collections import Counter
from itertools import product
from checks.eleven.campaign import archive, schedule, BUDGET
from checks.eleven.score import GRADES
from checks.engineering.ledger import check
from deliberation.choice import POLICIES
from deliberation.loop import observed
from discovery.record import load, digest, encode
from .audit import audit, HERE

SUMMARY = HERE / "summary.json"


def checked(data):
    grades = load(GRADES)
    check(grades["archive"] == digest(data), "foreign grades")
    table = grades["table"]
    for d, mode, _ in schedule():
        from checks.eleven.services import reference

        expected = [observed(reference(d.name, mode, x)) for x in d.public + d.menu + d.holdout]
        for key, v in table[d.name].items():
            grade = v["configs"][mode]
            if v["invalid"]:
                check(not grade["ok"], "accepted invalid syntax")
            else:
                misses = [
                    j
                    for j, (actual, y) in enumerate(zip(v["cells"], expected, strict=True))
                    if encode(actual) != encode(y)
                ]
                check(
                    grade["quick"] == misses
                    and grade["expected"] == digest(expected)
                    and set(map(int, grade["status"])) == set(grade["v8"])
                    and grade["ok"] == (not grade["quick"] and not grade["v8"]),
                    "inconsistent assessment",
                )
    return table


def failures(candidate, mode):
    if candidate["invalid"]:
        return list(range(31))
    g = candidate["configs"][mode]
    return sorted(set(g["quick"] + g["v8"]))


def rows(data, table):
    for item, (domain, mode, _) in zip(data["items"], schedule(), strict=True):
        group = table[domain.name]
        correct = {k for k, v in group.items() if v["configs"][mode]["ok"]}
        slate = item["slate"]
        versions = [f["version"] for f in slate]
        for f in slate:
            actual = group[f["version"]]
            if not actual["invalid"]:
                check(
                    encode(f["public"] + f["cells"]) == encode(actual["cells"][:15]),
                    "independent evaluation changed an initial forecast",
                )
        selectable = [v for v in versions if not any(i < 15 for i in failures(group[v], mode))]
        full = selectable[0] if selectable else None
        base = item["paths"]["direct"]["version"]
        ledger = {}
        for arm, path in item["paths"].items():
            decision = path["decision"]
            done = bool(path["delivery"] and path["delivery"]["submitted"])
            key = path["version"]
            bad = failures(group[key], mode) if key else []
            ok = done and key in correct
            steps = decision["steps"]
            moved = [i + 1 for i, s in enumerate(steps) if s.get("retracted")]
            ledger[arm] = dict(
                ok=ok,
                delivered=done,
                errors=bad,
                paid=bool(path["repair"]),
                pre=decision["chosen"] in correct,
                escaped=done and not ok,
                held=not done,
                rescued=ok and base not in correct,
                lost=base in correct and not ok,
                withheld=done and not any(i >= 15 for i in bad),
                menu=done and not any(3 <= i < 15 for i in bad),
                retracted=bool(moved),
                retractions=len(moved),
                shifts=moved,
                consensus_retracted=any(
                    s["plan"]["why"] == "challenge" and s.get("retracted") for s in steps
                ),
                rejected=sum(len(s.get("withdrawn", [])) for s in steps),
                corrected=bool(path["repair"] and ok),
                local_rescue=ok and base not in correct and not path["repair"],
                before=versions.index(base) if base else None,
                after=(versions.index(key) if key in versions else "new" if key else None),
                initial_valid=len(decision["initial"]),
                queries=len(steps),
                cost=BUDGET - decision["remaining"],
                lookups=decision["lookups"],
                repeat=decision["checks"],
                acceptance=(path["delivery"] or {}).get("observations", 0),
                first=steps[0]["plan"]["index"] if steps else None,
                picked=[s["plan"]["index"] for s in steps],
            )
        yield dict(
            id=f"{domain.name}-{mode}",
            name=domain.name,
            mode=mode,
            ranking=versions,
            arms=ledger,
            available=bool(set(versions) & correct),
            good=[i for i, v in enumerate(versions) if v in correct],
            all_questions=full in correct,
            indistinguishable=bool(full and full not in correct),
        )


FIELDS = (
    "ok",
    "delivered",
    "escaped",
    "held",
    "rescued",
    "lost",
    "withheld",
    "menu",
    "pre",
    "paid",
    "corrected",
    "local_rescue",
    "retracted",
    "retractions",
    "consensus_retracted",
    "rejected",
    "queries",
    "cost",
    "lookups",
    "repeat",
    "acceptance",
)


def pairing(items, a, b, outcome="ok"):
    def ok(r, arm):
        return r["arms"][arm][outcome]

    diff = Counter()
    wins = []
    losses = []
    same_pass = neither = 0
    for r in items:
        x, y = ok(r, a), ok(r, b)
        diff[r["name"]] += int(x) - int(y)
        if x and not y:
            wins.append(r["id"])
        elif y and not x:
            losses.append(r["id"])
        elif x:
            same_pass += 1
        else:
            neither += 1
    delta = sum(diff.values())
    flips = [
        sum(sign * v for sign, v in zip(seq, diff.values(), strict=True))
        for seq in product((-1, 1), repeat=len(diff))
    ]
    check(len(wins) + len(losses) + same_pass + neither == len(items), "unpaired")
    return dict(
        a=a,
        b=b,
        metric=outcome,
        wins=wins,
        losses=losses,
        both=same_pass,
        neither=neither,
        net=delta,
        by_task=dict(diff),
        drop_one=[min(delta - n for n in diff.values()), max(delta - n for n in diff.values())],
        tail=sum(abs(x) >= abs(delta) for x in flips) / len(flips),
        first_diff=sum(r["arms"][a]["first"] != r["arms"][b]["first"] for r in items),
        order_diff=sum(r["arms"][a]["picked"] != r["arms"][b]["picked"] for r in items),
    )


def summarize(data=None):
    if data is None:
        data = archive()
    account = audit(data)
    table = checked(data)
    items = list(rows(data, table))
    totals = {
        arm: {field: sum(int(row["arms"][arm][field]) for row in items) for field in FIELDS}
        for arm in POLICIES
    }
    all_candidates = [v for bank in table.values() for v in bank.values()]
    diff = sum(
        len(set(g["quick"]) ^ set(g["v8"]))
        for v in all_candidates
        if not v["invalid"]
        for g in v["configs"]
    )
    trials = sum(not v["invalid"] for v in all_candidates)
    return dict(
        account=account,
        items=items,
        summary=totals,
        versions=len(all_candidates),
        invalid=len(all_candidates) - trials,
        quick_cells=trials * 31,
        v8_cells=trials * 62,
        discrepancies=diff,
        initial_versions=sum(len(r["ranking"]) for r in items if not r["mode"]),
        attainable=sum(r["available"] for r in items),
        full_menu=sum(r["all_questions"] for r in items),
        full_menu_errors=[r["id"] for r in items if r["indistinguishable"]],
        pairs=[
            pairing(items, "decision", arm, key)
            for arm, key in (
                ("coverage", "ok"),
                ("coverage", "pre"),
                ("greedy", "pre"),
                ("dispute", "pre"),
                ("direct", "ok"),
            )
        ],
    )


if __name__ == "__main__":
    import argparse
    from checks.tenth_review.account import publish

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    data = summarize()
    publish(SUMMARY, data, p.parse_args().create)
    print(encode({k: v for k, v in data.items() if k != "items"}))
