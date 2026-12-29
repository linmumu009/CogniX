"""Reproduce supplemental analyses separately from the preregistered study."""

from __future__ import annotations

import argparse
from collections import Counter
import json
from pathlib import Path
from typing import Callable

from concepts import Book, Episode
from . import concept_limits, concept_scope, concept_stats
from .concepts.cases import CRITERION, Data, labels, law
from .concepts.oracle import check_result, require
from .concepts.streams import ALLOWANCE, PERMITTED, matches, streams
from .concepts.study import digest

RESULT = Path(__file__).with_name("concept-review.json")


class CheapestStudy(Book):
    """Replace only the ranking among allowed informative experiments."""

    def propose(self, criterion: str, scope: str, widths: list[int], budget: int) -> Data:
        offer = super().propose(criterion, scope, widths, budget)
        if offer["status"] != "propose":
            return offer
        for n in sorted(widths):
            alternative = super().propose(criterion, scope, [n], budget)
            if alternative["status"] == "propose":
                require(alternative["cost"] <= offer["cost"], "not cheapest")
                return alternative
        raise AssertionError("no eligible experiment")


def repeat(stream: Data, original: Data) -> Data:
    require(digest(stream) == original["materials"], "changed targets")
    b: Book = CheapestStudy()
    charges = []
    studies: list[tuple[int, int]] = []
    left = ALLOWANCE
    before = False
    for i, t in enumerate(stream["tasks"]):
        c = stream["first" if i < stream["switch"] else "second"]
        e = Episode(b, t, widths=PERMITTED, budget=left)
        paid: dict[str, int] = {}
        spent = extra = 0
        while (step := e.decide())["status"] == "ask":
            q = step["question"]
            if step["channel"] == "delivery":
                r = next(r for r in t["items"] if r["id"] == q["item"])
                require(not extra and r["id"] not in paid and q["input"] == r["x"], "invalid read")
                spent += r["cost"]
                value = law(c, r["x"])
                paid[r["id"]] = value
            else:
                require(
                    len(q["input"]) in PERMITTED and q["cost"] == 1 and extra < left,
                    "illegal study",
                )
                extra += 1
                value = law(c, q["input"])
            e.receive({"ticket": q["ticket"], "value": value})
        report = e.result()
        out = report["delivery"]
        check_result(t, paid, out, labels(c, t))
        require(spent == out["spent"] and extra == report["research_spent"], "unpaid control")
        charges.append(spent)
        left -= extra
        studies.extend((i, len(x["proposal"]["task"]["fields"])) for x in report["experiments"])
        b = e.completed()
        if i + 1 == stream["switch"]:
            before = matches(b.inspect(CRITERION), c)
    total = sum(charges) + ALLOWANCE - left
    return {
        "changed": studies != [(x[0], x[1]) for x in original["experiments"]],
        "match_both": before and matches(b.inspect(CRITERION), stream["second"]),
        "delivery": sum(charges),
        "research": ALLOWANCE - left,
        "default_saving": total - original["warm"] - original["research"],
        "tip": b.version,
    }


def control() -> Data:
    rounds, archive = concept_stats.load()
    out: Data = {}
    for name, r in rounds.items():
        raw = archive[name]["streams"]
        values = [repeat(s, baseline) for s, baseline in zip(streams(r["seed"]), raw, strict=True)]
        out[name] = {
            k: sum(v[k] for v in values)
            for k in ("changed", "match_both", "delivery", "research", "default_saving")
        }
        out[name]["relative"] = dict(
            Counter(
                "less" if v["default_saving"] > 0 else "more" if v["default_saving"] < 0 else "tie"
                for v in values
            )
        )
        out[name]["digest"] = digest(values)
    return out


def verify(quick: bool) -> None:
    expected = json.loads(RESULT.read_text("utf8"))
    steps: dict[str, Callable[[], Data]] = {
        "stats": concept_stats.analyze,
        "limits": concept_limits.analyze,
        "cheapest_study": control,
        "scope": concept_scope.run,
    }
    require(set(expected) == set(steps), "incomplete review")
    for key, action in steps.items():
        if quick and key in ("cheapest_study", "scope"):
            continue
        observed = action()
        require(observed == expected[key], "different supplemental result: " + key)
        print("Verified", key, digest(observed), flush=True)
    if not quick:
        print("Verified review", digest(expected))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--quick", action="store_true", help="only the saved paths and positional limits"
    )
    verify(parser.parse_args().quick)
