"""Post-hoc fault controls, outside the sealed outcomes. No network or installation.

Perturb only an offered plan. Give the unguarded arm an oracle-correct final answer
to test whether guessing can bypass verification. For the guarded arm, supply a
valid public replacement to test recoverability, not the model's chance of revising.
"""

from __future__ import annotations

import argparse
import json
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

from comparison.broker import load
from comparison.domain import fixture, syntax, unpack
from comparison.episode import Trial, simple
from copy_agent.files import Data
from proposal_agent.bench import tables
from proposal_agent.experiment import checked_tree, expand
from proposal_agent.rules import Rejected, examine, revise

from .field_audit import FIELD
from .field_truth import as_list, change, keys, objection, plans, witness
from .study_audit import check, numbering


def local_gate(card: Data, plan: list[Any]) -> int:
    """Check the two named hypotheses only. Never search for an omitted third one."""
    exp = syntax(card, plan)
    a, b, _, patch = plan
    g = card["shape"][0]
    if a == b or any(numbering(card["rows"], keys(x, g)) != card["seen"] for x in (a, b)):
        return 2
    if patch != change(card, a):
        return 4
    return 0 if exp.forecasts[0] != exp.forecasts[1] else 3


def third_hypothesis() -> Data:
    """Only column 4 is ruled out. Naming 1 and 2 need not exclude 3."""
    card = {
        "shape": [0, 1],
        "edit": [4, 4],
        "rows": [[1, 1, 1, 0], [2, 2, 2, 0], [0, 0, 0, 0], [1, 1, 1, 1]],
        "seen": [2, 4, 1, 3],
    }
    ambiguous: list[Any] = [[1], [2], [[0, 1, 0, 0], [1, 0, 1, 0]], [4, 1]]
    separated: list[Any] = [[1], [2], [[0, 1, 2, 0], [1, 2, 0, 0], [2, 0, 1, 0]], [4, 1]]
    options = plans(card)
    check(options == [[1], [2], [3]], "wrong counterexample")
    check(not local_gate(card, ambiguous), "local predicate should accept")
    try:
        examine(card, expand(card, ambiguous))
    except Rejected as error:
        check(error.reason[0] == 3, "wrong objection")
    else:
        raise AssertionError("ignored unnamed survivor")
    exp = examine(card, expand(card, separated))
    third = numbering(separated[2], keys(options[2], 0))
    proof = witness(exp.forecasts[0], third)
    old, rule = revise(card, exp, third, unpack(card, [proof, [3], [4, 3]]))
    check(
        old.order == (3,) and rule.groups == (4,) and rule.order == (3,), "lost third explanation"
    )
    return {
        "card": card,
        "hypotheses": options,
        "insufficient": ambiguous,
        "sufficient": separated,
        "aliased": [numbering(ambiguous[2], keys(k, 0)) for k in options],
        "distinguished": [numbering(separated[2], keys(k, 0)) for k in options],
        "revised": [proof, [3], [4, 3]],
    }


def experiment(case: Data, folder: Path) -> Data:
    task = fixture(case["seed"], case["family"])
    check(task.seal() == case["seal"], "workload mismatch")
    card = task.card
    world = task.arms[case["side"]]
    proposal = simple(card)
    a, b, probe, change_a = proposal
    valid = plans(card)
    check(
        not objection(card, proposal, valid) and not local_gate(card, proposal),
        "bad positive control",
    )
    faulty = {
        "duplicate": ([a, a, probe, change_a], 2),
        "confounded": ([a, b, card["rows"][:2], change_a], 3),
        "wrong_edit": ([a, b, probe, change(card, b)], 4),
    }
    total: Counter[str] = Counter()
    details = {}
    for name, (bad, code) in faulty.items():
        check(objection(card, bad, valid) == local_gate(card, bad) == code, "misclassified control")
        gated = Trial(folder / ("checked-" + name), task, case, "checked")
        plain = Trial(folder / ("plain-" + name), task, case, "plain")
        stopped = gated.receive(bad)
        check(
            stopped["reason"] == code
            and gated.experiment is None
            and not any((gated.folder / "evidence").iterdir()),
            "paid for rejected plan",
        )
        measured = plain.receive(bad)
        proof = witness(measured["forecasts"][0], measured["actual"])
        plain.final = [proof, as_list(world.before), as_list(world.target)]
        result = plain.finish()
        check(
            result["readings"] == 1
            and not result["verified"]
            and result["status"] == f"invalid_{code}"
            and not any((plain.folder / "copies").iterdir()),
            "lucky guess accepted",
        )
        fresh = gated.receive(proposal)
        check(gated.attempts == 2 and gated.experiment is not None, "replacement failed")
        assert gated.experiment is not None
        proof = witness(fresh["forecasts"][0], fresh["actual"])
        chosen = b if proof[0] else a
        _, rule = revise(
            card, gated.experiment, gated.facts, unpack(card, [proof, chosen, change(card, chosen)])
        )
        _, count = checked_tree(world, rule)
        check(load(gated.folder / "evidence/debit.json")["cost"] == 1, "replacement overcharged")
        total.update(
            {
                "bad_plans": 1,
                "checked_prevented": 1,
                "local_prevented": 1,
                "plain_spent": 1,
                "plain_guess_rejected": 1,
                "replacement_passed_tree": 1,
                "pair_checks": count,
            }
        )
        details[name] = code
    width = len(card["rows"][0])
    distinct = sum(
        numbering(table, keys(a, card["shape"][0])) != numbering(table, keys(b, card["shape"][0]))
        for table in tables(width)
    )
    return {
        "id": case["id"],
        "family": case["family"],
        "objections": details,
        "counters": dict(total),
        "all_tables": 4**width,
        "distinct_tables": distinct,
    }


def controls() -> Data:
    cases = load(FIELD / "sealed.json")["tasks"]["cases"]
    items = []
    for case in cases:
        with TemporaryDirectory(prefix="field-negative-") as tmp:
            items.append(experiment(case, Path(tmp).resolve()))
    totals: Counter[str] = Counter()
    for row in items:
        totals.update(row["counters"])
    return {
        "post_hoc": True,
        "model_calls": 0,
        "new_deliveries": 0,
        "totals": dict(totals),
        "controls": items,
        "additional_example": third_hypothesis(),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    data = controls()
    path = FIELD / "controls.json"
    if args.write:
        with path.open("x", encoding="utf-8", newline="\n") as f:
            json.dump(data, f, indent=2, sort_keys=True, ensure_ascii=False)
            f.write("\n")
    else:
        check(json.loads(path.read_bytes()) == data, "fault controls differ")
    print(json.dumps(data["totals"]))


if __name__ == "__main__":
    main()
