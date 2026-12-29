"""Hostile priors, arbitrary current labels and exact scope/budget controls."""

from __future__ import annotations

from collections import Counter
from itertools import product
import json
from pathlib import Path

from concepts import Book, Session
from concepts.history import import_reviews
from concepts.learning import Track
from concepts.machines import programs

from .oracle import Data, check_result, exercise, require

EXAMPLES = Path(__file__).resolve().parents[2] / "examples/concepts"


def all_priors() -> Data:
    counts: Counter[str] = Counter()
    cases = changed = 0
    # Inject each program into the planner, even ones the learning path would
    # refuse to promote. These are stress cases, not training results.
    for i in range(len(programs())):
        old = Track(0, (("a", 2), ("b", 3)), (i,), True, True)
        for xs in [("000", "001", "111", "101"), ("110", "110", "000", "011")]:
            for k in range(5):
                t = {
                    "scope": "branch",
                    "criterion": "test",
                    "budget": 7,
                    "fields": list("xyz"),
                    "goal": {"at_least": k} if k else "detail",
                    "items": [
                        {"id": str(j), "x": x, "cost": cost}
                        for j, (x, cost) in enumerate(zip(xs, (1, 2, 3, 1)))
                    ],
                }
                # No assumption relating current truth to the prior, or to the words.
                for ys in product((0, 1), repeat=4):
                    s = Session(t, old, "stress")
                    result, _ = exercise(t, ys.__getitem__, session=s, inspect_views=True)
                    state = result["verdict"]
                    check_result(t, result["paid"], state, list(ys))
                    counts[state["binding"]["state"]] += 1
                    cases += 1
                    changed += int(
                        any(v != result["forecast"][key] for key, v in result["paid"].items())
                    )
    require(cases == 12800 and changed > 0 and counts["withdrawn"] > 0, "weak prior stress")
    return {"cases": cases, "disconfirmed_primary": changed, "by_binding": dict(counts)}


def controls() -> Data:
    b = Book()
    t = json.loads((EXAMPLES / "new.json").read_text("utf8"))
    history = json.loads((EXAMPLES / "past.json").read_text("utf8"))
    import_reviews(b, history)
    old = b.export()
    first = b.start(t).decide()
    q = first["question"]
    require(q["method"] == "reuse", "missing positive control")
    receipt = {"ticket": q["ticket"], "value": 1}
    require(b.start(t, [receipt]).decide()["answer"] is True, "no witness")
    require(Book().start(t).decide()["question"]["item"] != q["item"], "no memory effect")
    denied = b.start(dict(t, blocked=[t["items"][-1]["id"]])).decide()
    short = b.start(dict(t, budget=t["budget"] - 1)).decide()
    require(denied["status"] == "blocked" and short["status"] == "over_budget", "unsafe experiment")
    require(
        not any("question" in row or row["spent"] for row in [denied, short]), "spent without plan"
    )
    require(
        b.start(dict(t, criterion="other")).decide()["binding"]["state"] == "none", "wrong scope"
    )
    rejections = 0
    for task, rs in [
        (dict(t, scope="next"), [receipt]),
        (dict(t, criterion="redefined"), [receipt]),
        (dict(t, goal="detail"), [receipt]),
        (dict(t, budget=9), [receipt]),
        (dict(t, fields=t["fields"][::-1]), [receipt]),
        (dict(t, items=t["items"][::-1]), [receipt]),
        (t, [receipt, receipt]),
        (t, [dict(receipt, value=True)]),
    ]:
        try:
            b.start(task, rs)
        except ValueError:
            rejections += 1
        else:
            raise AssertionError("stale or malformed receipt")
    b.revoke(history[0]["scope"])
    require(b.inspect(t["criterion"])["state"] == "empty", "forgot to invalidate")
    require(
        b.start(t).decide()["question"]["item"] == Book().start(t).decide()["question"]["item"],
        "revoked history still steers",
    )
    try:
        b.start(t, [receipt])
    except ValueError:
        rejections += 1
    else:
        raise AssertionError("invalidated authorization")
    old["events"][0]["receipts"][0]["value"] ^= 1
    try:
        Book.load(old)
    except ValueError:
        rejections += 1
    else:
        raise AssertionError("changed record")
    return {
        "rejections": rejections,
        "budget": short["status"],
        "permission": denied["status"],
        "revoked": b.inspect(t["criterion"])["state"],
    }
