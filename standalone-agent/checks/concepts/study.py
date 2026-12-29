"""Paired trials and sequential revision. Hidden mechanisms never enter the book."""

from __future__ import annotations

from collections import Counter
from fractions import Fraction
from hashlib import sha256
import json
from typing import Any

from concepts import Book

from .cases import CRITERION, FAMILIES, PAIRS, TARGETS, Data, cohort, labels, law
from .oracle import check_result, evaluate, exercise, require, simple


def encoded(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def digest(value: Any) -> str:
    return sha256(encoded(value).encode("utf8")).hexdigest()


def audit(book: Book, card: Data, answers: list[int]) -> Data:
    result, s = exercise(card, answers.__getitem__, book=book, inspect_views=True)
    check_result(card, result["paid"], result["verdict"], answers)
    verdict = result["verdict"]
    book.commit(s)
    memory = book.inspect(card["criterion"])
    require(memory == verdict["next_memory"], "unexpected learning after commit")
    if verdict["change"] == "validated":
        require(result["forecast"] == result["paid"], "promoted without accurate advance forecast")
    return {
        "scope": card["scope"],
        "width": len(card["fields"]),
        "spent": verdict["spent"],
        "event": verdict["change"],
        "status": memory["state"],
        "epoch": memory["epoch"],
        "program": memory.get("program", {}).get("id"),
        "binding": verdict["binding"],
    }


def certify_transfer(c: Data, mem: Data, flip: int) -> None:
    require(mem["state"] == "tested", "failed to form a concept")
    # Check all Hamming weights on widths not available to the learner,
    # including widths outside the inspection interface.
    for n in (8, 15, 23, 41, 101):
        for k in range(n + 1):
            x = "1" * k + "0" * (n - k)
            require(evaluate(mem["program"], x) == (law(c, x) ^ flip), "wrong extension")


def compare(b: Book, t: Data, y: list[int], training: list[tuple[Fraction, int]]) -> Data:
    charged = []

    def read(i: int) -> int:
        require(i not in charged, "double read")
        charged.append(i)
        return y[i]

    results = {}
    for arm, book in (("warm", b), ("cold", Book())):
        charged.clear()
        result, s = exercise(t, read, book=book)
        out = result["verdict"]
        check_result(t, result["paid"], out, y)
        require(charged == [a[0] for a in result["steps"]], "extra measurement")
        require(out["spent"] == sum(t["items"][i]["cost"] for i in charged), "unpaid check")
        if arm == "warm":
            replayed = b.start(t, s.result()["receipts"])
            require(replayed.result() == s.result(), "changed on replay")
        results[arm] = {"cost": out["spent"], "path": list(charged)}
        if arm == "warm":
            results[arm].update(
                {
                    "methods": [q[2] for q in result["steps"]],
                    "binding": out["binding"]["state"],
                    "change": out["change"],
                    "answer": out["answer"],
                }
            )
    baselines: dict[str, list[tuple[Fraction, int]]] = {"cheap": [], "nearest": training}
    for mode, examples in baselines.items():
        charged.clear()
        trace = simple(t, read, examples)
        require(trace == charged, "missing baseline charge")
        rows = t["items"]
        k = t["goal"]["at_least"]
        win = sum(y[i] for i in trace)
        require(
            (win >= k) == (sum(y) >= k) and (win >= k or len(trace) - win > len(rows) - k),
            "bad baseline",
        )
        results[mode] = {"cost": sum(rows[i]["cost"] for i in trace), "path": trace}
    return results


def course(c: Data) -> list[Data]:
    b = Book()
    training: list[tuple[Fraction, int]] = []
    prior = []
    for t in c["sources"]:
        answers = labels(c, t)
        prior.append(audit(b, t, answers))
        training.extend(
            (Fraction(r["x"].count("1"), len(r["x"])), y) for r, y in zip(t["items"], answers)
        )
    require(sum(q["event"] == "validated" for q in prior) == 1, "missing validation")
    b = Book.load(b.export())
    mem = b.inspect(CRITERION)
    certify_transfer(c, mem, 0)
    group = [c["family"], c["symbol"], c["flip"]]
    out = []
    initial_tip = b.export()["tip"]
    for j, case in enumerate(c["targets"]):
        t = case["card"]
        require(all(len(r["x"]) > 5 for r in t["items"]), "training width reused")
        for condition in ["same", "mask", "inverted", "order"] if j < PAIRS else ["same"]:
            y = labels(c, t, condition, case["distractor"])
            measured = compare(b, t, y, training)
            use = measured["warm"]
            if condition == "same":
                require(use["binding"] == "original", "false withdrawal")
            if condition == "mask":
                require(use["binding"] != "withdrawn", "missed admissible binding")
            require(
                (use["binding"] == "withdrawn") == (use["change"] == "withdrawn"), "lost revocation"
            )
            out.append(
                {
                    "group": group,
                    "index": j,
                    "scope": t["scope"],
                    "condition": condition,
                    "card": digest(t),
                    "threshold": t["goal"]["at_least"],
                    "labels": "".join(map(str, y)),
                    **measured,
                }
            )
    require(b.export()["tip"] == initial_tip, "a paired task trained its twin")

    # Deliberately change what matters. Full reviews make all alternative
    # bindings testable. Do not tell the subject which field has been added.
    t = c["masked"]
    rebinding = audit(b, t, labels(c, t, "mask", c["ignored"]))
    require(
        rebinding["binding"]["state"] == "rebound"
        and rebinding["binding"]["possible_omissions"] == [t["fields"][c["ignored"]]],
        "wrong local repair",
    )
    require(b.inspect(CRITERION) == mem, "a local exception became a permanent rule")
    t = c["drift"]
    rejected = audit(b, t, labels(c, t, "inverted"))
    require(
        rejected["event"] == "withdrawn" and rejected["binding"]["state"] == "withdrawn",
        "stale rule",
    )
    require(
        rejected["epoch"] == mem["epoch"] + 1 and rejected["status"] != "tested",
        "promoted on failure",
    )
    later = [audit(b, t, labels(c, t, "inverted")) for t in c["return"]]
    final = Book.load(b.export()).inspect(CRITERION)
    require(
        final["program"] != mem["program"] and any(q["event"] == "validated" for q in later),
        "failed to replace",
    )
    certify_transfer(c, final, 1)
    require(
        not ({q["scope"] for q in prior} & {q["scope"] for q in final["sources"]}),
        "retired basis leaked",
    )
    out.append(
        {
            "condition": "sequence",
            "group": group,
            "formation": prior,
            "masked": rebinding,
            "withdrawal": rejected,
            "replacement": later,
            "tip": b.export()["tip"],
        }
    )
    return out


def summarize(rows: list[Data]) -> Data:
    tracks = len(FAMILIES) * 2
    summary: Data = {}
    for kind in ("same", "mask", "inverted", "order"):
        part = [r for r in rows if r["condition"] == kind]
        require(
            len(part) == tracks * (TARGETS if kind == "same" else PAIRS), "incomplete test matrix"
        )

        def relative(a: int, b: int) -> str:
            return "less" if a < b else "more" if a > b else "equal"

        summary[kind] = {
            "tasks": len(part),
            "cost": {
                a: sum(r[a]["cost"] for r in part) for a in ("warm", "cold", "cheap", "nearest")
            },
            "reads": {
                a: sum(len(r[a]["path"]) for r in part)
                for a in ("warm", "cold", "cheap", "nearest")
            },
            "warm_vs_cold": dict(
                Counter(relative(r["warm"]["cost"], r["cold"]["cost"]) for r in part)
            ),
            "changed_first": sum(r["warm"]["path"][0] != r["cold"]["path"][0] for r in part),
            "adapted_order": sum("adapt" in r["warm"]["methods"] for r in part),
            "binding": dict(Counter(r["warm"]["binding"] for r in part)),
        }
    transitions = [r for r in rows if r["condition"] == "sequence"]
    require(len(transitions) == tracks, "lost change trials")
    train = sum(e["spent"] for r in transitions for e in r["formation"])
    summary["sequence"] = {
        "courses": tracks,
        "training": train,
        "drift_audits": sum(r["withdrawal"]["spent"] + r["masked"]["spent"] for r in transitions),
        "replacement_reviews": sum(e["spent"] for r in transitions for e in r["replacement"]),
    }
    costs = summary["same"]["cost"]
    summary["net_saved"] = costs["cold"] - costs["warm"] - train
    return summary


def batch(seed: int) -> tuple[Data, list[Data]]:
    rows = [row for example in cohort(seed) for row in course(example)]
    return summarize(rows), rows
