"""From blank memory to discovery and replacement without a change notification."""

from __future__ import annotations

from collections import Counter
from random import Random
from typing import Iterator

from concepts import Book, Episode

from .cases import CRITERION, FAMILIES, Data, card, labels, law, weighted
from .oracle import check_result, evaluate, exercise, require
from .study import audit, digest

LENGTH = 96
ALLOWANCE = 64
PERMITTED = [2, 3, 4, 5, 6, 7]


def streams(seed: int) -> Iterator[Data]:
    # Even the task distribution ignores the location of the switch.
    rng = Random(f"stream.{seed}")
    for family in FAMILIES:
        for symbol in "01":
            first: Data = {"family": family, "symbol": symbol, "flip": rng.randrange(2)}
            if symbol == "0":
                second = {**first, "flip": 1 - first["flip"]}
            else:
                other = rng.choice([f for f in FAMILIES if f != family])
                second = {**first, "family": other, "flip": rng.randrange(2)}
            at = rng.randint(34, 55)
            tasks = []
            for _ in range(LENGTH):
                width = rng.randrange(8, 15)
                size = rng.randint(16, 24)
                need = rng.choice((1, 2, size, size - 1, size // 2))
                tasks.append(
                    card(
                        rng,
                        width,
                        [weighted(rng, width, rng.randrange(width + 1)) for _ in range(size)],
                        need,
                    )
                )
            yield {"first": first, "second": second, "switch": at, "tasks": tasks}


def matches(memory: Data, c: Data) -> bool:
    if memory["state"] != "tested":
        return False
    return all(
        evaluate(memory["program"], "0" * (n - i) + "1" * i) == law(c, "0" * (n - i) + "1" * i)
        for n in range(2, 18)
        for i in range(n + 1)
    )


def follow(stream: Data) -> Data:
    b = Book()
    left = ALLOWANCE
    records = []
    experiments = []
    before = after = removed = None
    tested_at = None
    at = stream["switch"]
    for pos, t in enumerate(stream["tasks"]):
        c = stream["first" if pos < at else "second"]
        y = labels(c, t)
        # The actual agent controls the transition between delivery and study.
        # Only answer its selected query. Keep the checker out of the loop.
        episode = Episode(b, t, widths=PERMITTED, budget=left)
        measured = []
        research: list[str] = []
        while (decision := episode.decide())["status"] == "ask":
            q = decision["question"]
            if decision["channel"] == "delivery":
                idx = next(i for i, r in enumerate(t["items"]) if r["id"] == q["item"])
                require(idx not in measured and not research, "late or repeated delivery read")
                measured.append(idx)
                value = y[idx]
            else:
                require(
                    "delivery" in decision and len(q["input"]) in PERMITTED, "unauthorized study"
                )
                require(len(research) < left and q["cost"] == 1, "research overrun")
                research.append(q["input"])
                value = law(c, q["input"])
            episode.receive({"ticket": q["ticket"], "value": value})
        whole = episode.result()
        require(
            whole["status"] == "settled" and whole["research_spent"] == len(research),
            "incomplete episode",
        )
        # Reconstruct each channel separately, with the pre-episode book.
        reference = b.fork()
        result, s = exercise(t, y.__getitem__, book=b)
        cold, _ = exercise(t, y.__getitem__)
        for r in (result, cold):
            check_result(t, r["paid"], r["verdict"], y)
        start = result["verdict"]
        require(
            measured == [q[0] for q in result["steps"]] and whole["delivery"] == s.result(),
            "research changed the delivery promise",
        )
        reference.commit(s)
        records.append(
            [
                start["spent"],
                cold["verdict"]["spent"],
                start["binding"]["state"],
                [q[0] for q in result["steps"]],
                [q[0] for q in cold["steps"]],
            ]
        )
        if pos >= at and start["binding"]["state"] == "withdrawn" and removed is None:
            removed = pos - at + 1
        used = []
        for log in whole["experiments"]:
            proposal = log["proposal"]
            task = proposal["task"]
            n = len(task["fields"])
            keys = [r["x"] for r in task["items"]]
            require(
                n in PERMITTED and task["budget"] == len(keys) == proposal["cost"] <= left,
                "study allowance exceeded",
            )
            require(
                len(set(keys)) == len(keys) and {k.count("1") for k in keys} == set(range(n + 1)),
                "unrepresentative check",
            )
            used.extend(keys)
            entry = reference.inspect(CRITERION)
            require(n not in {x["width"] for x in entry["sources"]}, "reused validation width")
            require(entry["state"] != "tested", "unnecessary research")
            if "predictions" in proposal:
                require(
                    proposal["predictions"] == [evaluate(entry["program"], x) for x in keys],
                    "after-the-fact prediction",
                )
            targets = labels(c, task)
            review = audit(reference, task, targets)
            require(review["spent"] == len(keys), "unaccounted research")
            if review["event"] == "validated":
                require(proposal["predictions"] == targets, "premature promotion")
            experiments.append(
                [
                    pos,
                    n,
                    proposal["purpose"],
                    review["event"],
                    review["program"],
                    "".join(map(str, targets)),
                ]
            )
            left -= review["spent"]
        b = episode.completed()
        require(
            used == research and b.version == reference.version, "missed trial or changed ledger"
        )
        if tested_at is None and b.inspect(CRITERION)["state"] == "tested":
            tested_at = pos + 1
        if pos == at - 1:
            before = b.inspect(CRITERION)
        if pos >= at and after is None and removed is not None and matches(b.inspect(CRITERION), c):
            after = pos - at + 1
    final = b.inspect(CRITERION)
    require(before is not None and len(records) == LENGTH, "missing horizon")
    assert before is not None
    require(
        Book.load(b.export()).inspect(CRITERION) == final, "lost or changed state after restart"
    )
    return {
        "old": stream["first"],
        "new": stream["second"],
        "switch": at,
        "initial_match": matches(before, stream["first"]),
        "final_match": matches(final, stream["second"]),
        "first_tested": tested_at,
        "withdrawal_delay": removed,
        "replacement_delay": after,
        "warm": sum(v[0] for v in records),
        "cold": sum(v[1] for v in records),
        "research": ALLOWANCE - left,
        "steps": records,
        "experiments": experiments,
        "materials": digest(stream),
        "tip": b.export()["tip"],
    }


def summarize(rows: list[Data]) -> Data:
    require(len(rows) == 2 * len(FAMILIES), "missing streams")
    return {
        "streams": len(rows),
        "tasks": sum(len(r["steps"]) for r in rows),
        "warm": sum(r["warm"] for r in rows),
        "cold": sum(r["cold"] for r in rows),
        "research": sum(r["research"] for r in rows),
        "net_saved": sum(r["cold"] - r["warm"] - r["research"] for r in rows),
        "net_positive": sum(r["cold"] > r["warm"] + r["research"] for r in rows),
        "audits": sum(len(r["experiments"]) for r in rows),
        "initial_match": sum(r["initial_match"] for r in rows),
        "final_match": sum(r["final_match"] for r in rows),
        **{
            key: dict(Counter(str(r[key]) for r in rows))
            for key in ("first_tested", "withdrawal_delay", "replacement_delay")
        },
    }


def batch(seed: int) -> tuple[Data, list[Data]]:
    rows = [follow(s) for s in streams(seed)]
    return summarize(rows), rows
