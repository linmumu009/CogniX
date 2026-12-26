"""Offline counterfactuals with the actual proposals. No desktop process or model requests."""

from __future__ import annotations

import json
from collections import Counter
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any, Iterator
from unittest.mock import patch

from decision_agent import cognix
from proposal_agent.bench import pair
from proposal_agent.experiment import exports
from proposal_agent.ledger import Ledger, answer_ok, create
from proposal_agent.sensors import sensors
from proposal_agent.study import contract

from .study_audit import BASE, STUDIES, Data, check, check_pair, digest, read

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


def challenge(spec: Data, proposals: dict[str, Reply], counts: Counter[str]) -> None:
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
        proposals = {c["label"]: c["result"]["proposal"] for c in tape["calls"]}
        challenge(spec, proposals, counts)
    print(json.dumps({"frozen_files": len(stamped), **counts}, sort_keys=True))


if __name__ == "__main__":
    main()
