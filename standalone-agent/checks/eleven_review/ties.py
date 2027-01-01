"""Post-hoc sensitivity of last probes to the deterministic digest tie-breaker."""
from __future__ import annotations

import argparse
from collections import Counter
from fractions import Fraction

from checks.eleven.campaign import archive
from checks.eleven_guard.campaign import RESULT, tasks
from checks.eleven_guard.score import FILE
from checks.engineering.ledger import check
from checks.tenth_review.account import publish
from discovery.record import load, encode, digest
from .audit import HERE

PATH = HERE / "ties.json"


def analyze():
    rows = load(RESULT)
    s = load(FILE)
    check(s["actions"] == digest(rows), "wrong interventions")
    details = {}
    groups = {}
    for row, (_, d, task, *_) in zip(rows, tasks(archive()), strict=True):
        group = ("cross" if row["crossed"] else "seen") + (
            "_full" if row["drop"] is None else "_missing"
        )
        case = f'{group}-{d.name}-{row["mode"]}-{row["drop"]}'
        g = s["cases"][case]
        for rule in ("neighbor", "coverage"):
            label = group + "_" + rule
            item = row["checks"][rule]["plan"]
            if item["index"] is None:
                continue
            values = {}
            for j, score in item["available"].items():
                i = int(j)
                price = task.offers[i].cost
                value = Fraction(score)
                rank = (
                    (value, -price)
                    if item["reason"] == "neighbor"
                    else (value, value * price, -price)
                )
                values[i] = rank
            tied = [i for i, v in values.items() if v == max(values.values())]
            hits = [i for i in tied if i in g["exposes"]]
            pick = max(tied, key=lambda i: digest(task.offers[i].point))
            check(pick == item["index"], "unexplained selection")
            cases = groups.setdefault(label, Counter())
            cases.update(
                asked=1,
                tied=len(tied) > 1,
                changes=0 < len(hits) < len(tied),
                observed=pick in hits,
                minimum=len(hits) == len(tied),
                maximum=bool(hits),
                expected=Fraction(len(hits), len(tied)),
                anchored=item["reason"] == "neighbor",
            )
            if 0 < len(hits) < len(tied):
                details[case + "-" + rule] = dict(tied=tied, hits=hits, pick=pick)
    for key, row in groups.items():
        row["expected"] = str(row["expected"])
    return dict(summary=groups, ambiguous=details)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    data = analyze()
    publish(PATH, data, p.parse_args().create)
    print(encode(data))
