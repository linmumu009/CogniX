"""Does the apparent blind spot survive every order of equally priced observations?"""

from __future__ import annotations

import argparse
from copy import deepcopy
from itertools import combinations
from pathlib import Path
from random import Random

from discovery.agent import Agent as Original
from discovery.record import Data, digest, load
from .concepts.oracle import require
from .discovery import release
from .discovery.oracle import checked
from .discovery.suspicion import scaled
from .discovery.worlds import Law
from .short_tables import __main__ as prior
from .short_tables import recurrent

REPORT = Path(__file__).with_suffix(".json")
PARENT = "76aae5472628961948f6cb1321b7a8e10340c32ed073759f05d2d5f12481e30c"


def bit_changes(work: Data, anchor: str, options: list[str], g: Law) -> Data:
    """Score unanticipated single and double bit changes, independently of the chosen order."""
    now = [r["x"] for r in work["present"]["items"]]
    future = [r["x"] for job in work["queue"] for r in job["items"]]
    scores: Data = {}
    for n in (1, 2):
        effects = []
        for indices in combinations(range(len(anchor)), n):

            def change(x: str) -> int:
                return sum(x[i] != anchor[i] for i in indices) % 2

            if not any(map(change, now)) or not any(map(change, future)):
                continue
            if all(change(x) == g(x) for x in now + future):
                continue
            effects.append([change(x) for x in options])
        scores[str(n)] = {
            "possible": len(effects),
            "caught": [sum(v[i] for v in effects) for i in range(len(options))],
        }
    return scores


def one(seed: int, row: Data, source: tuple[Original, Law, str]) -> Data:
    original, f, key = source

    def g(x: str) -> int:
        return recurrent.miss(x, row["operation"])

    _, owner, record = recurrent.expose(original, seed, key, f, g)
    require(record == row["history"], "changed history")
    panel = recurrent.pressure(Random(f"pressure.{seed}"), key, f, g)
    require(digest(panel) == row["case"], "changed material")
    current = [r["x"] for r in panel["present"]["items"]]
    choices = [i for i, x in enumerate(current) if g(x)]
    require(len(choices) == 4 and not g(current[0]), "different tie")
    # Hold the observed prefix and the whole queue fixed. Only swap one
    # unobserved row with another. Labels never enter a planning request.
    previous = None
    outcomes = []
    for index in choices:
        high = scaled(panel, 48)
        items = high["present"]["items"]
        first = choices[0]
        items[first], items[index] = items[index], items[first]
        b = {"work": high, "study": {"widths": [], "budget": 0, "price": 8, "calls": 0}}

        def other(x: str) -> int:
            return f(x) ^ int(x[4])

        def concealed(x: str) -> int:
            return f(x) ^ int(x not in current)

        outcomes_for_choice: Data = {}
        before = None
        for name, law in (
            ("stable", f),
            ("concealed", concealed),
            ("repeat", lambda x: f(x) ^ g(x)),
            ("fifth", other),
        ):
            state = checked(deepcopy(owner), b, law)
            require(
                state["delivery"] == row["proof"]
                and len(state["probes"]) == 1
                and state["probes"][0][0] == items[first]["id"],
                "different selection",
            )
            decision = state["audit_history"][0].copy()
            decision.pop("item")
            previous = previous or decision
            require(decision == previous, "the expected values were not tied")
            if name in ("stable", "concealed"):
                observed = (state["history"], state["receipts"][:-1])
                if before is None:
                    before = observed
                require(before == observed, "decision saw a future measurement")
            require(state["retired"] == (name != "stable"), "wrong retirement")
            early = state["audit"]["status"] == "withdrawn"
            outcomes_for_choice[name] = {
                "early": early,
                "cost": state["total"],
                "tip": state["tip"],
            }
            if index == first and name != "concealed":
                old = row["learned_high"]["outcomes"]["other" if name == "fifth" else name]
                require(state["tip"] == old["tip"] and early == old["early"], "changed baseline")
        require(
            outcomes_for_choice["repeat"]["early"]
            and not outcomes_for_choice["concealed"]["early"],
            "unexplained forecast",
        )
        outcomes.append(outcomes_for_choice)
    options = [current[i] for i in choices]
    return {
        "original": row["case"],
        "anchor": current[0],
        "options": options,
        "gain": previous["net_value"] if previous else None,
        "worlds": outcomes,
        "effects": bit_changes(panel, current[0], options, g),
    }


def run() -> Data:
    plan = prior.validate()
    results = load(prior.REPORT)
    require(
        digest(results) == PARENT and results["registration"] == digest(plan),
        "different comparison",
    )
    sources = {k: recurrent.acquired(*k) for k in prior.gains()}
    trials = []
    for tag in prior.ROUNDS:
        data = [
            release.parse_json(line)
            for line in (prior.HERE / f"round-{tag}-changes.jsonl").read_text("utf8").splitlines()
        ]
        require(
            digest(data) == results["rounds"][tag]["recurrence"]["digest"], "changed experience"
        )
        for i, row in enumerate(data):
            trials.append(
                one(plan["rounds"][tag]["seed"] + i, row, sources[row["round"], row["family"]])
            )
        print(tag, "tie sets", len(data), flush=True)
    return {
        "source": PARENT,
        "histories": len(trials),
        "reorderings": sum(len(t["worlds"]) for t in trials),
        "records": digest(trials),
        "early": {
            mode: [sum(t["worlds"][i][mode]["early"] for t in trials) for i in range(4)]
            for mode in ("stable", "repeat", "fifth", "concealed")
        },
        "hypotheses": {
            n: {
                "possible": sum(t["effects"][n]["possible"] for t in trials),
                "caught": [sum(t["effects"][n]["caught"][i] for t in trials) for i in range(4)],
            }
            for n in ("1", "2")
        },
        "example": trials[0],
    }


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--write", action="store_true")
    args = p.parse_args()
    report = run()
    release.put(REPORT, release.pretty(report), args.write)
    print("Order sensitivity", digest(report), report["early"], report["hypotheses"])


if __name__ == "__main__":
    main()
