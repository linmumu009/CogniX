"""Offline counterfactuals with the actual proposals. No desktop process or model requests."""

from __future__ import annotations

import json
from collections import Counter
from contextlib import contextmanager
from functools import cache
from itertools import permutations
from pathlib import Path
from random import Random
from tempfile import TemporaryDirectory
from typing import Any, Iterator
from unittest.mock import patch

from decision_agent import cognix
from proposal_agent.bench import pair
from proposal_agent.experiment import exports
from proposal_agent.ledger import Ledger, answer_ok, create
from proposal_agent.sensors import sensors
from proposal_agent.study import contract

from .study_audit import (
    BASE,
    STUDIES,
    Data,
    check,
    check_pair,
    checksum,
    digest,
    read,
    signal_value,
)

Reply = list[Any]
COHORT = STUDIES / "revised"


@contextmanager
def responses(spec: Data, replies: list[Reply]) -> Iterator[Ledger]:
    """Inject the *content* as fresh answers to the right questions, not stale receipts.
    A rejection must be semantic. No test uses the desktop connection.
    """
    with TemporaryDirectory(prefix="study-control-") as tmp:
        root = create(Path(tmp).resolve() / "run", spec)
        route = {"model": "fixture", "provider": "offline", "protocol": "test"}
        results = [dict(route, proposal=r) for r in replies]
        check(all(answer_ok("discover", r) for r in replies), "invalid proposal encoding")
        with (
            patch.object(cognix, "study_connection", return_value=dict(route, route="fake")),
            patch.object(cognix, "study_proposal", side_effect=results) as stub,
        ):
            log = Ledger(root, spec, live=True, allowance=len(replies))
            yield log
            check(stub.call_count == len(log.calls) == len(replies), "unexpected resubmission")
            check(all("offline" == c["result"]["provider"] for c in log.calls), "unexpected route")


def independent_prices(
    rows: list[list[list[int]]], slow: int, chosen: list[int], counts: Counter[str]
) -> tuple[int, int]:
    """Minimize the worst total for this log puzzle without the planner.
    Every cut tests a prefix. Preparation can be deferred until identification:
    it changes no reading and is only needed to build at the slow stage.
    """
    n = len(rows)
    price = {4: 1, 5: 2}[n]
    stages = tuple(range(1, n + 1))

    def solve(rule: list[int] | None, surcharge: int = 0) -> int:
        bits = {s: {signal_value(r, rule) for r in rows[s - 1]} for s in stages} if rule else {}

        @cache
        def worst(left: tuple[int, ...]) -> int:
            if len(left) == 1:
                return 2 + (2 * price if slow in left else 0)  # build, verify, optional prep
            basic = price + min(max(worst(left[:i]), worst(left[i:])) for i in range(1, len(left)))
            if not bits:
                return basic
            parts = [tuple(s for s in left if b in bits[s]) for b in (0, 1)]
            # If any outcome leaves all cases possible, asking cannot help
            # in the worst case. This also precludes a useful repeated read.
            if left in parts:
                return basic
            return min(basic, price + surcharge + max(worst(p) for p in parts))

        return worst(stages)

    base, approved = solve(None), solve(chosen)
    budget = 3 * price + 2
    check(base == 4 * price + 2 and approved == budget, "incorrect minimum")
    check(solve(chosen, 1) > budget, "cost increase should break guarantee")
    for op in (1, 2, 3):
        for x, y in permutations(range(1, 5), 2):
            rule = [op, x, y]
            equivalent = rule == chosen or (op != 2 and [op, y, x] == chosen)
            check((solve(rule) <= budget) == equivalent, "unexpected qualifying predicate")
            counts["priced_predicates"] += 1
    counts[f"minimum_{base}_to_{approved}"] += 1
    return base, approved


def challenge(spec: Data, calls: list[Data], counts: Counter[str]) -> None:
    proposals = {c["label"]: c["result"]["proposal"] for c in calls}
    questions = {c["label"]: c["question"] for c in calls}
    seed = spec["seed"]
    for kind in (2, 3, 4):
        label = f"export-{kind}"
        task = pair(seed, kind)
        plan = proposals[label + "-1"]
        left, right = (proposals[label + f"-{arm}-1"] for arm in "ab")
        # The other repair looks correct on the public example.
        a, b = task.arms
        check(a.grade(task.card["rows"]) == b.grade(task.card["rows"]), "public evidence changed")
        check(a.expected() != b.expected(), "no hidden distinction")
        same = task.card["rows"][:2]
        weak = [plan[0], plan[1], same, plan[3]]
        with responses(spec, [weak, same]) as log:
            r = exports(log, label, task)
            check(r["status"] == "repeated" and not r["arms"], "bought a useless trial")
            check(
                not list((log.root / "evidence").glob("*-experiment.json")), "charged without cause"
            )
            check(not list((log.root / "copies").iterdir()), "created an unauthorized copy")
            counts["ambiguous_probes"] += 1

        for i, key in enumerate(("witness", "explanation", "repair", "entire_response")):
            # Swap one field at a time. Force the proposer to insist twice.
            x, y = left.copy(), right.copy()
            if i < 3:
                x[i], y[i] = y[i], x[i]
            else:
                x, y = right, left
            check(x != left and y != right, "vacuous mutation")
            with responses(spec, [plan, x, x, y, y]) as log:
                r = exports(log, label, task)
                check(
                    r["status"] == "incomplete"
                    and [a["status"] for a in r["arms"]] == ["repeated"] * 2,
                    "accepted a wrong field",
                )
                evidence = log.root / "evidence"
                check(len(list(evidence.glob("*-reading.json"))) == 2, "missing empirical test")
                check(not list(evidence.glob("*-approval.json")), "repair approved")
                check(not list((log.root / "copies").iterdir()), "bad repair reached copy engine")
                counts[key] += 2

        if kind == 2:
            # Switch from a bad experiment and wrong repairs to the actual good ones.
            # This consumes every allowed proposal, with no relaxation on the copies.
            with responses(spec, [weak, plan[2], right, left, left, right]) as log:
                r = exports(log, label, task)
                check(r["status"] == "passed", "valid correction was not accepted")
                check_pair(log.root, r, seed, counts)

    for n in (4, 5):
        label = f"logs-{n}"
        old = proposals[label + "-v1-1"]
        with responses(spec, [old, old, old]) as log:
            r = sensors(log, label, n, seed)
            check(r["status"] == "repeated" and len(r["versions"]) == 1, "old observation accepted")
            folder = log.root / "evidence"
            check(read(folder / (label + "-v2-withdrawal.json"))["witness"], "no disproof")
            check(not (folder / (label + "-v2-debit.json")).exists(), "paid for a stale predicate")
            counts["stale_observations"] += 1

        with responses(spec, [old, proposals[label + "-v2-1"]]) as log:
            r = sensors(log, label, n, seed)
            check(r["status"] == "passed" and len(r["versions"]) == 2, "missing revision")
            for i, version in enumerate(r["versions"], 1):
                req = read(log.root / f"requests/{i:03d}.json")
                check(checksum(req["task"]) == questions[f"{label}-v{i}-1"], "changed input")
                base, cost = independent_prices(
                    req["task"]["data"]["rows"],
                    Random(seed).randrange(2, n),
                    version["predicate"],
                    counts,
                )
                check(base == r["without_sensor"]["minimum"], "wrong original cost")
                check(cost == version["coverage"]["worst"] == r["budget"], "wrong plan cost")


def main() -> None:
    frozen = json.loads((COHORT / "frozen.json").read_bytes())
    previous = json.loads((STUDIES / "frozen.json").read_bytes())
    check(
        frozen["criteria"]
        == previous["criteria"]
        == {"pairs": 5, "logs": 3, "all_families": True, "violations": 0},
        "changed acceptance",
    )
    stamped = frozen["files"]
    for path, expected in stamped.items():
        check(
            digest((BASE / path).read_bytes().replace(b"\r\n", b"\n")) == expected,
            "changed after freeze: " + path,
        )
    check(
        stamped["checks/studies/PROTOCOL.md"] == previous["files"]["checks/studies/PROTOCOL.md"],
        "protocol changed",
    )
    counts: Counter[str] = Counter()
    for i, spec in enumerate(frozen["sets"], 1):
        check(contract("transfer", spec["seed"]) == spec, "sealed task changed")
        tape = read(COHORT / f"round-{i}.json")
        check(tape["manifest"] == spec, "wrong transfer recording")
        challenge(spec, tape["calls"], counts)
    print(json.dumps({"frozen_files": len(stamped), **counts}, sort_keys=True))


if __name__ == "__main__":
    main()
