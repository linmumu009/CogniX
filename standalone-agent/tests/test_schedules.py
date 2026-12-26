"""Exhaust all valid interleavings of a host request and three independent changes."""

import unittest
from itertools import permutations

from .fixtures import action, session, task


def timeline(order: str, kind: str, outcome: str) -> int:
    raw = task(action("candidate", cost=2, kind=kind), budget=2)
    raw["initial"] = ["prior"]
    raw["goals"].append({"id": "retained", "evidence": [["prior"]]})
    a = session(raw)
    sent = False
    for i, event in enumerate(order):
        prefix = order[: i + 1]
        withdrawn = "W" in prefix
        revised = "C" in prefix
        permitted = not withdrawn and not revised
        admissible = True
        if event == "D":
            sent = permitted
        if event in "RD":
            admissible = permitted
        elif event in "FG":
            admissible = sent
        try:
            if event == "R":
                a.reserve("id", "candidate")
            elif event == "D":
                a.dispatch("id")
            elif event in "FG":
                if outcome == "yes":
                    a.receive("id", raw["scope"], "ok")
                else:
                    a.no_effect("id")
            elif event == "C":
                a.revise(1, frozenset(["retained"]), frozenset())
            elif event == "W":
                a.withdraw("s")
            else:
                a.apply({"type": "proposer", "name": "swapped"})
        except ValueError:
            if admissible:
                raise
        else:
            if not admissible:
                raise AssertionError(f"accepted prohibited event {event} at {prefix}")

        reserved = "R" in prefix and "D" not in prefix and permitted
        charged = 2 if sent else 0
        held = 2 if reserved else 0
        finished = sent and "F" in prefix
        # The following specification uses only the public event order, not the agent state.
        if sent and not finished:
            status = "reconcile"
        elif finished and outcome == "yes" and kind == "change" and withdrawn:
            status = "conflict"
        elif revised or (finished and outcome == "yes" and not withdrawn):
            status = "deliver"
        elif withdrawn:
            status = "no_strategy"
        elif sent:
            status = "over_budget"
        elif reserved:
            status = "reserved"
        else:
            status = "act"
        result = a.decide()
        actual = (result["status"], result["choice"], a.spent, a.reserved, a.available)
        expected = (
            status,
            "candidate" if status == "act" else None,
            charged,
            held,
            2 - charged - held,
        )
        if actual != expected:
            raise AssertionError(f"{kind} {outcome} {prefix}: {actual} vs {expected}")
    return len(order)


class Schedules(unittest.TestCase):
    def test_every_order(self) -> None:
        count = 0
        for events in permutations("RDFGCWP"):
            # R reserve, D send, F final result, G duplicate of the result.
            # C cancel, W withdraw source and P replace proposer can occur at any boundary.
            if [v for v in events if v in "RDFG"] != list("RDFG"):
                continue
            for kind in ("observe", "change"):
                for outcome in ("yes", "none"):
                    count += timeline("".join(events), kind, outcome)
        self.assertEqual(count, 210 * 2 * 2 * 7)
