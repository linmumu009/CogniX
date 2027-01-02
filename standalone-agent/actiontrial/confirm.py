"""Two independently authored checks joined to the post-score tables."""
from discovery.record import digest, load
from .analysis import BY_MODEL, inputs, summarize
from .crosscheck import audit
from .design import BATCH, HERE, check
from .recount.__main__ import run


def confirm(analysis):
    other = run(HERE)
    check(other == load(BATCH / "recount.json"), "independent account changed")
    independent = audit(*inputs())
    check(independent == load(BATCH / "crosscheck.json"), "independent JS domain changed")

    def same_cost(a, b):
        for k in ("input", "output", "cached", "reasoning", "ms", "tokens"):
            check(a[k] == b[k] and a[k + "_missing"] == b["unknown"][k], "cost mismatch: " + k)
        check(a["requests"] == b["requests"] and a["us"] == b["call_us"], "call mismatch")

    same_cost(analysis["physical"]["all"], other["physical"])
    rows = analysis["rows"]
    for panel in "abh":
        for model, arms in other["panels"][panel].items():
            for arm, result in arms.items():
                members = [
                    x
                    for x in rows
                    if x["panel"] == panel
                    and (model == "all" or x["model"] == BY_MODEL[model])
                    and (arm == "all" or x["arm"] == arm)
                ]
                s = summarize(members)
                same_cost(s["usage"], result["cost"])
                check(
                    s["tool_us"] == result["cost"]["tool_us"]
                    and s["tool_cells"] == result["cost"]["cells"],
                    "inconsistent local costs",
                )
                for a, b in (
                    ("n", "n"),
                    ("wrong", "wrong"),
                    ("wrong_edit", "wrong_edit"),
                    ("good", "accepted"),
                    ("held", "held"),
                    ("ask", "correct_ask"),
                    ("solved", "pass_task"),
                ):
                    check(s[a] == result[b], f"{panel}/{model}/{arm} {a} mismatch")
                if panel == "a":
                    check(
                        s["public_fail"] == result["first_counterexample"]
                        and s["repaired"] == result["retried"]
                        and s["repaired_good"] == result["repaired"],
                        "wrong repair count",
                    )
    subjects = {x["id"]: x for x in rows if x["panel"] in "bh"}
    for x in independent["rows"]:
        m = subjects.pop(x["id"])
        check(
            (m["task"], m["group"], m["arm"]) == (x["task"], x["group"], x["arm"]),
            "unpaired assessment",
        )
        for phase, key in [("open", "initial"), ("probe", "follow")]:
            totals = x[phase]
            points = m[key]
            check(totals["n"] == len(points) and totals["gate_disagreement"] == 0, "invalid gate")
            for alternative, direct in [
                ("valid", "legal"),
                ("diagnostic", "diagnostic"),
                ("false", "false"),
                ("null", "null"),
                ("empty", "empty"),
                ("source_gap", "split"),
                ("bound_gap", "conflict"),
            ]:
                if direct == "conflict" and x["source"] is None:
                    check(
                        totals[alternative] is None and not any(r[direct] for r in points),
                        "unauthorized conflict",
                    )
                else:
                    check(
                        totals[alternative] == sum(r[direct] for r in points),
                        "point mismatch: " + direct,
                    )
            expected = totals["source_pair"] if x["source"] is None else totals["bound_pair"]
            check(expected == sum(v["valid_read"] for v in points), "insufficient pair")
        check(
            m["advised"] == x["eligible"]
            and m["eligible"] == x["invalid_opportunity"]
            and m["open_all"] == x["open_all_valid"]
            and m["restored"] == bool(x["same_measured"])
            and bool(m["advised"] and m["retry_valid"]) == x["recovered"],
            "different recovery judgment",
        )
    check(not subjects, "missing independent read check")
    print(
        "cost and endpoints match for",
        len(rows),
        "paths, JS checks match for",
        len(independent["rows"]),
        "investigations",
    )


if __name__ == "__main__":
    confirm(load(BATCH / "analysis.json"))
