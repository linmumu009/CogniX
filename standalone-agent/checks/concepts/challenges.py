"""Controls for silent change and changes faster than learning can pay back."""

from __future__ import annotations

from dataclasses import replace

from concepts import Book, Episode
from concepts.history import import_reviews
from concepts.research import experiment
from .cases import CRITERION, Data, labels, law
from .oracle import check_result, exercise, require
from .streams import PERMITTED, streams, ALLOWANCE


def silent() -> Data:
    # The answer to a threshold task may be known while the world model is wrong.
    history = []
    for width in (2, 3, 4):
        history.append(
            {
                "scope": str(width),
                "criterion": CRITERION,
                "fields": list("abcd"[:width]),
                "observations": [["1" * i + "0" * (width - i), i % 2] for i in range(width + 1)],
            }
        )
    b = Book()
    import_reviews(b, history)
    t = {
        "scope": "blind",
        "criterion": CRITERION,
        "fields": list("abcde"),
        "items": [
            {"id": str(i), "x": x, "cost": 1} for i, x in enumerate(("00000", "00001", "11110"))
        ],
        "goal": {"at_least": 1},
        "budget": 3,
    }
    results = []
    for ys in ([0, 1, 0], [1, 1, 0]):
        r, s = exercise(t, ys.__getitem__, book=b)
        check_result(t, r["paid"], r["verdict"], ys)
        results.append(s.result())
    require(results[0] == results[1] and results[0]["readings"] == {"1": 1}, "observational leak")
    changed = dict(t, scope="broader", goal="detail")
    y = [1, 1, 0]
    result, _ = exercise(changed, y.__getitem__, book=b, inspect_views=True)
    check_result(changed, result["paid"], result["verdict"], y)
    require(result["verdict"]["change"] == "withdrawn", "kept a contradicted concept")
    return {
        "target_evidence": results[0]["readings"],
        "unseen_prediction": results[0]["initial_forecast"]["0"],
        "unseen_actual": 1,
        "change_on_full_audit": result["verdict"]["change"],
    }


class AlwaysStudy(Book):
    """Ablation only. Keep the counterevidence but bypass the pause."""

    def propose(self, criterion: str, scope: str, widths: list[int], budget: int) -> Data:
        prior = self._tracks[criterion]
        return experiment(replace(prior, paused=False), criterion, scope, widths, budget)


def churn(seed: int, *, pause: bool = True) -> Data:
    # A short, hostile workload reusing the first 12 cards of each stream.
    # Only the environment changes, with no public hint or notification.
    cold = warm = paid = withdrawn = uses = tasks = pauses = 0
    for stream in streams(seed):
        b = Book() if pause else AlwaysStudy()
        left = ALLOWANCE
        for i, t in enumerate(stream["tasks"][:12]):
            c = {**stream["first"], "flip": stream["first"]["flip"] ^ (i % 2)}
            ys = labels(c, t)
            e = Episode(b, t, widths=PERMITTED, budget=left)
            while (state := e.decide())["status"] == "ask":
                q = state["question"]
                value = law(c, q["input"])
                e.receive({"ticket": q["ticket"], "value": value})
            final = e.result()
            pauses += int(final["stop"].get("reason") == "await_ordinary_support")
            b = e.completed()
            require(0 <= final["research_spent"] <= left, "churn budget")
            left -= final["research_spent"]
            measured = final["delivery"]
            check_result(t, measured["readings"], measured, ys)
            blank, _ = exercise(t, ys.__getitem__)
            check_result(t, blank["paid"], blank["verdict"], ys)
            cold += blank["verdict"]["spent"]
            paid += final["research_spent"]
            warm += measured["spent"]
            withdrawn += int(measured["binding"]["state"] == "withdrawn")
            uses += int(measured["initial_memory"]["state"] == "tested")
            tasks += 1
    return {
        "tasks": tasks,
        "cold": cold,
        "warm": warm,
        "research": paid,
        "net_saved": cold - warm - paid,
        "withdrawals": withdrawn,
        "started_tested": uses,
        "paused_jobs": pauses,
    }
