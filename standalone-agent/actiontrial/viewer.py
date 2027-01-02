"""Generate a local report with a strict field projection and no network dependencies."""
import json
from .design import HERE, BATCH, OPENINGS, check
from discovery.record import load, digest
from .wire import inspect
from .analysis import inputs

FIELDS = """id group panel model arm rep repo task good wrong ask held op why need
proposed repaired public_fail last_length remaining effort open_error retry_valid restored
retry_signal real_read signal has_opening open_all advised eligible points measured""".split()


def data(report):
    groups, records, grades = inputs()
    rows = {r["id"]: r for r in report["rows"]}
    scores = {x["id"]: x for x in grades}
    info = dict(physical=report["physical"]["all"], rows=[])
    additional = load(BATCH / "extended.json")["attempts"]
    observed = {v["id"]: v for v in load(BATCH / "review.json")["observations"]}
    receipts = load(BATCH / "points.json")
    for group, rec in zip(groups[16:], records[16:], strict=True):
        for v in rec["rows"]:
            row = rows.pop(v["id"])
            grade = scores.pop(v["id"])
            view = {k: row[k] for k in FIELDS if k in row}
            view["ref"] = row["id"][:9]
            if v["id"] in observed:
                checkup = observed[v["id"]]
                view["recheck"] = dict(
                    source=checkup["source"],
                    n=len(checkup["points"]),
                    conflict=checkup["conflict"],
                    blocked=checkup["blocked"],
                    unresolved=checkup["unresolved"],
                    new=checkup["newly_wrong"],
                )
            if row["origin"]:
                view["prefix"] = list(OPENINGS).index(row["origin"]) + 1
            if v["question"]:
                view["question"] = v["question"]
            view["failed"] = list(grade["hidden"])
            if v["id"] in additional:
                view["extra"] = list(additional[v["id"]]["fail"])
            view["calls"] = []
            for j in v["calls"]:
                c = rec["calls"][j]
                r = c["reply"]
                view["calls"].append(
                    dict(
                        phase=c["phase"],
                        limit=c["limit"],
                        issue=c["issue"],
                        token=r.get("tokens"),
                        reason=r.get("reasoning"),
                        output=r.get("output"),
                        ms=r.get("ms"),
                        code=c["request"][:9],
                        shared=sum(j in x["calls"] for x in rec["rows"]) > 1,
                    )
                )
            view["reads"] = []
            observations = iter(receipts.get(v["id"], []))
            for e in v["events"]:
                if e["kind"] == "read":
                    readings = []
                    for recpoint in e["receipts"]:
                        point, issue, _ = inspect(row["task"], recpoint["input"])
                        shown = dict(recpoint)
                        if issue is not None:
                            shown["invalid"] = True
                        elif v["id"] in observed:
                            source = observed[v["id"]]["source"]
                            values = recpoint.get("readings", {})
                            if source and all(
                                "result" in values.get(k, {}) for k in (source, "candidate")
                            ):
                                final = next(observations)
                                check(digest(point) == final["point"], "misaligned observation")
                                shown["terminal"] = {
                                    k: final[k] for k in ("source", "final", "before", "after")
                                }
                        readings.append(shown)
                    view["reads"].append(readings)
                if e["kind"] == "check":
                    view.setdefault("checked", []).append(
                        [k for k, y in e["receipts"].items() if y != "pass"]
                    )
            check(next(observations, None) is None, "missing observation")
            info["rows"].append(view)
    check(not rows and not scores, "viewer omitted paths")
    return info


def render(report):
    public = json.dumps(
        data(report), ensure_ascii=True, sort_keys=True, separators=(",", ":"), allow_nan=False
    )
    template = (HERE / "view.html.in").read_text("utf8")
    check(template.count("@@VIEW_DATA@@") == 1, "invalid template")
    return template.replace(
        "@@VIEW_DATA@@",
        public.replace("<", r"\u003c").replace(">", r"\u003e").replace("&", r"\u0026"),
    )


if __name__ == "__main__":
    (HERE / "RESULTS.html").write_text(
        render(load(BATCH / "analysis.json")), encoding="utf8", newline="\n"
    )
