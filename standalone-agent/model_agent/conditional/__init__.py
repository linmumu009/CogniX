"""Opt-in delegation for one model-chosen pair and experiment, after the pilot."""
from copy import deepcopy

from deliberation.work import module
from discovery.record import digest
from engineering.workspace import revision
from ..loop import Agent, Hold


def extend(request):
    q = deepcopy(request)
    fields = q["schema"]["properties"]["plan"]["properties"]
    fields["op"]["enum"].append("resolve")
    q["system"] = (
        "An extra, optional action is available: resolve. Use it only if you authorize "
        "automatic delivery of the unique passing implementation among TWO explicit bodies "
        "on your proposed new tests. Both must satisfy all prior mandatory examples. "
        "A new mandatory observation must disprove one. Ties and dual failures return "
        "a receipt without delivery. Otherwise use probe to retain control. "
        "On the last turn you may also use resolve. Never treat an optional source as binding."
    )
    return q


class ConditionalAgent(Agent):
    def run(self, decide, turns, *, cut=""):
        def offer(q):
            actual = extend(q)
            # The base log binds the unextended state. This binds the exact wire request.
            self.emit("conditional_request", digest=digest(actual))
            return decide(actual)

        return super().run(offer, turns, cut=cut)

    def turn(self, plan):
        if not isinstance(plan, dict) or plan.get("op") != "resolve":
            return super().turn(plan)
        if not plan.get("body") or not plan.get("alternative"):
            return dict(status="need_two_explicit_bodies")
        before = len(self.facts)
        receipt = super().turn(dict(plan, op="probe"))
        if "candidates" not in receipt:
            return receipt
        pair = receipt["candidates"]
        winners = [i for i, item in enumerate(pair) if not item["failures"]]
        if len(pair) != 2 or len(winners) != 1:
            return dict(receipt, status="no_unique_winner")
        selected = winners[0]
        failures = pair[1 - selected]["failures"]
        fresh = [r["input"] for r in self.facts[before:]]
        if not all(r["input"] in fresh and set(r["actual"]) == {"value"} for r in failures):
            return dict(receipt, status="need_two_previously_viable_predictions")
        if len(self.facts) < self.contract.minimum:
            return dict(receipt, status="missing_required_probes")
        key = ("body", "alternative")[selected]
        version = pair[selected]["version"]
        if revision(module(plan[key])) != version:
            raise Hold("candidate_changed")
        self.emit("delegated_selection", version=version, field=key, experiment=receipt)
        # No new observation, fresh JS execution and the same independent write gate.
        confirm = super().turn(dict(plan, op="deliver", body=plan[key], alternative="",
                                    inputs=[], compare=False))
        return dict(confirm, selected=key, experiment=receipt)
