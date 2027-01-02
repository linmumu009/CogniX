"""Publish paired costs without counting shared or ineligible reviews as extra samples."""
import csv
from io import StringIO
from statistics import median
from discovery.record import load
from .design import BATCH, ARMS, check
from .analysis import TIERS, available, grouped, policy, result


def records(data, unseen):
    enriched = []
    for r in data["rows"]:
        x = unseen["outcomes"].get(r["id"])
        check(
            bool(x) == (r["panel"] == "n" and r["op"] == "submit" and r["need"] == "submit"),
            "incomplete sensitivity analysis",
        )
        fields = dict(unseen_points=0, unseen_fail=0, repeat="", robust=False, unresolved=False)
        if x:
            fields["unseen_points"] = x["n"]
            fields["unseen_fail"] = x["differences"] + x["errors"] + x["unknown"]
            fields["repeat"] = x["first"]["repeat"] if x["first"] else ""
            fields["unresolved"] = fields["repeat"] in ("unresolved", "not_reproduced")
            fields["robust"] = r["both"] and fields["unseen_fail"] == 0
        enriched.append(dict(**r, **fields))
    return enriched


def text(rows):
    buf = StringIO(newline="")
    writer = csv.DictWriter(buf, fieldnames=list(rows[0]), lineterminator="\n")
    writer.writeheader()
    for row in rows:
        writer.writerow({k: int(v) if isinstance(v, bool) else v for k, v in row.items()})
    return buf.getvalue()


def compact(x):
    return {
        k: x[k]
        for k in (
            "n",
            "plus",
            "minus",
            "same",
            "net",
            "repositories",
            "nonzero",
            "omit_min",
            "omit_max",
            "p",
        )
    }


def tables(data, summary, unseen, timings):
    rows = records(data, unseen)
    effects = []
    for condition, panels in summary.items():
        panel, tier = condition.split("-")
        for subset, table in panels.items():
            for key, pair in table["pairs"].items():
                for field, value in pair.items():
                    if isinstance(value, dict):
                        effects.append(
                            dict(
                                panel=panel,
                                tier=tier,
                                subset=subset,
                                base=key[0],
                                trial=key[1],
                                metric=field,
                                **compact(value)
                            )
                        )
    policies = []
    for tier in TIERS:
        for panel in "nh":
            groups = grouped([r for r in rows if r["panel"] == panel])
            for gate, arms in (("", ARMS), ("K", "SK"), ("A", "SA")):
                for arm in arms:
                    used = [policy(g, arm, tier, gate) for g in groups]
                    stats = result(used)
                    method = gate or arm
                    cost = points = batches = 0
                    if method in "KA":
                        for g in groups:
                            p = g["P"]
                            if available(p, tier):
                                timed = timings[p["group"]][method]
                                cost += median(timed["us"])
                                points += timed["cells"]
                                batches += int(timed["cells"] > 0)
                    # Both the signal and its self-review control need the trigger to run locally.
                    policies.append(
                        dict(
                            panel=panel,
                            tier=tier,
                            trigger=gate or "always",
                            arm=arm,
                            opportunities=sum(available(g["P"], tier) for g in groups),
                            distinct_views=sum(x["reviewed"] and x["shown"] > 0 for x in used),
                            **stats,
                            calls_to_retest=batches,
                            retested_points=points,
                            local_retest_us=cost,
                            robust=sum(x["robust"] for x in used) if panel == "n" else "",
                            unresolved=sum(x["unresolved"] for x in used) if panel == "n" else "",
                            gate_wrong=stats["wrong"] - stats["caught"],
                            gate_good=stats["good"] - stats["false_stop"]
                        )
                    )
    return {"paths.csv": text(rows), "effects.csv": text(effects), "policies.csv": text(policies)}


def export(data, summary, create=False):
    data_files = tables(data, summary, load(BATCH / "unseen.json"), load(BATCH / "timings.json"))
    for name, contents in data_files.items():
        path = BATCH / name
        if create and not path.exists():
            with path.open("x", encoding="utf8", newline="\n") as out:
                out.write(contents)
        check(path.read_text("utf8") == contents, "table drift " + name)
    print("structured tables OK", flush=True)
