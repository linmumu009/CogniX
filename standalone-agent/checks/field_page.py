"""Check or refresh only the embedded data in the self-contained comparison page."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from comparison.broker import load
from comparison.domain import fixture
from comparison.fixed import scenario
from comparison.native import ROOT
from copy_agent.files import Data

from .field_audit import FIELD, Fixed, verify
from .field_stats import cost, report
from .field_truth import keys, witness
from .study_audit import check, numbering

PAGE = ROOT / "COMPARISON.html"
START = '<script type="application/json" id="evidence">'
END = "</script>"


def calibration(path: Path = FIELD / "calibration.json") -> Data:
    blob = json.loads(path.read_bytes())
    check(blob["included_in_study"] is False, "calibration scope")
    counts = {"requests": 0, "input": 0, "output": 0, "tokens": 0}
    for sample in blob["calibration"]:
        use = sample["usage"]
        rows = sample["physical_responses"]
        check(
            use["requests"] == len(rows)
            and use["input"] == sum(r[1] for r in rows)
            and use["output"] == sum(r[2] for r in rows)
            and use["tokens"] == use["input"] + use["output"]
            and use["missing"] == 0,
            "calibration drift",
        )
        for k in counts:
            counts[k] += use[k]
    return counts


def detail(case: Data, r: Data) -> Data:
    calls = cost(r["calls"])
    trial = {
        k: r[k]
        for k in ("status", "duration_us", "reasons", "final", "plan", "readings", "verified")
    }
    trial.update(
        tokens=calls["tokens"],
        missing=calls["missing"],
        calls=calls["requests"],
        outputs=[c["reply"].get("output_tokens") for c in r["calls"]],
        refusals=[json.loads(arg) for arg, ans in r["history"] if "reason" in ans],
    )
    if r["readings"]:
        task = fixture(case["seed"], case["family"])
        g = task.card["shape"][0]
        a, b, table, _ = r["plan"]
        predicted = [numbering(table, keys(x, g)) for x in (a, b)]
        actual = numbering(table, task.arms[case["side"]].before)
        trial.update(forecasts=predicted, actual=actual, witness=witness(predicted[0], actual))
    if r["verified"]:
        trial.update(effects={**r["copy"], "pairs": r["checked_pairs"]})
    return trial


def example(rows: Fixed) -> Data:
    row = next(
        r
        for r in rows
        if r["type"] == "precise" and r["minimum"] <= r["budget"] < r["greedy"]["worst"]
    )
    layout, sensor = scenario(row["seed"], row["type"])
    return {
        **row,
        "slow": layout.slow,
        "setup": layout.setup,
        "read_price": layout.read_price,
        "signal_price": sensor.price,
    }


def projection(fixed: Fixed, journals: Fixed, rows: Fixed) -> Data:
    sealed = load(FIELD / "sealed.json")
    summary = report(sealed, fixed, journals, rows)
    controls = json.loads((FIELD / "controls.json").read_bytes())
    posthoc = json.loads((FIELD / "diagnosis.json").read_bytes())
    check(posthoc["post_hoc"] and posthoc["new_requests"] == 0, "diagnosis scope")
    local = {}
    for arm, info in posthoc["groups"].items():
        check(
            info["original_success"] == summary["all"][arm]["delivered"]
            and info["cases"] == summary["all"][arm]["tasks"]
            and info["prefix_usage"]["tokens"] + info["final_usage"]["tokens"]
            == summary["all"][arm]["tokens"],
            "inconsistent inference subset",
        )
        local[arm] = {
            "before": info["original_success"],
            "after": info["derived_success"],
            "cases": info["cases"],
            "omitted": info["final_usage"]["requests"],
            "tokens": info["final_usage"]["tokens"],
            "corrected": {
                x["id"]: x["final"] for x in info["records"] if x["id"] in info["additional"]
            },
        }
    fields = (
        "tasks",
        "delivered",
        "refuted",
        "requests",
        "tokens",
        "missing",
        "measurements",
        "total_us",
        "peak_us",
        "operations",
        "verification_us",
        "decisions_us",
        "failures",
        "applications",
    )

    def compact(groups: Data) -> Data:
        return {k: {key: r[key] for key in fields} for k, r in groups.items()}

    items = []
    for case in sealed["tasks"]["cases"]:
        states = {r["arm"]: detail(case, r) for r in rows if r["id"] == case["id"]}
        if states:
            card = fixture(case["seed"], case["family"]).card
            items.append({"id": case["id"], "family": case["family"], "card": card, "arms": states})
    return {
        "primary": {k: v for k, v in summary["pairs"]["plain"].items() if k != "both_costs"},
        "fixed": summary["fixed"],
        "example": example(fixed),
        "journals": journals,
        "totals": compact(summary["all"]),
        "subset": compact(summary["native_subset"]),
        "physical": summary["physical"],
        "shared": summary["shared"],
        "calibration": calibration(),
        "cases": items,
        "diagnosis": local,
        "controls": controls["totals"],
        "third": controls["additional_example"],
        "gates": summary["primary"],
    }


def render(template: str, data: Data) -> str:
    before, marker, rest = template.partition(START)
    _, ending, after = rest.partition(END)
    check(marker and ending and START not in rest, "page markers")
    compact = json.dumps(data, separators=(",", ":"), ensure_ascii=False, sort_keys=True)
    safe = compact.replace("&", r"\u0026").replace("<", r"\u003c").replace(">", r"\u003e")
    return before + START + "\n" + safe + "\n" + END + after


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--write", action="store_true")
    args = ap.parse_args()
    source = PAGE.read_text(encoding="utf8")
    data = projection(*verify())
    expected = render(source, data)
    if args.write:
        PAGE.write_text(expected, encoding="utf8", newline="\n")
    else:
        check(expected == source, "page does not reflect archive")
    print("Verified", len(data["cases"]), "cases in", PAGE.name)


if __name__ == "__main__":
    main()
