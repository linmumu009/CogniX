"""Paired, post-hoc recovery on all original records. No online dependency."""

from __future__ import annotations

from discovery.record import Data, digest, load
from synthesis.projection import Selective
from synthesis.proposer import Proposals
from ..concepts.oracle import require
from ..discovery import (
    calibration,
    pairs,
    performance,
    physical,
    release,
    search,
    suspicion,
    worlds,
)
from .novel import arm


def round_again(spec: Data, tag: str, baseline: Data) -> tuple[Data, Data]:
    raw = release.read_rows(tag, "responses")
    original = release.read_rows(tag, "trials")
    require(
        digest(raw) == baseline["digests"]["responses"]
        and digest(original) == baseline["digests"]["trials"],
        "different source records",
    )
    source = performance.Tape(saved=raw)
    builder = Proposals(source, model_first=True, combine_two=True)
    effective = performance.Tape(builder)
    seed, side = spec["seed"], spec["side"]
    stats, rows = performance.batch(seed, side, effective)
    require(source.report() == baseline["performance"]["model"], "divergent raw requests")
    # Gate the real model availability with the real receipts. Do not count a locally
    # constructed fallback as a successful model response.
    stats["effective"] = stats.pop("model")
    stats["model"] = source.report()
    require(all(t["network_slot"] for t in builder.history), "unexpected local branch")
    local = []
    for c, current, old in zip(worlds.courses(seed, side), rows, original, strict=True):
        require(current["material"] == old["material"], "changed case")
        if old["exact"]:
            require(current["runs"] == old["runs"], "changed an earlier success")
        f = worlds.environment(c["family"], c["symbol"], c["invert"])
        control = arm(c, f, Selective())
        local.append(
            {
                "family": c["family"],
                "exact": control["exact"],
                "cost": control["cost"],
                "sources": [v["source"] for v in control["decisions"]],
                "tip": control["waves"][-1]["tip"],
            }
        )
    routing = search.run(seed, side, rows, effective.entries)
    comp = pairs.run(seed, side, effective.entries, rows)
    xml = physical.run(seed, side, effective.entries[: rows[0]["calls"]], rows[0])
    opinion, probes = suspicion.run(seed)
    updated = calibration.run(seed)
    require(
        opinion == baseline["suspicion"]
        and digest(probes) == baseline["digests"]["audit"]
        and updated == baseline["calibration"],
        "revised an unchanged control",
    )
    summary = {
        "performance": stats,
        "routing": routing,
        "combined": comp["combined"],
        "suspicion": opinion,
        "calibration": updated,
        "xml": xml,
        "no_model_cost": sum(item["cost"] for item in local),
        "no_model_exact": sum(
            item["exact"] for item in local if item["family"] in worlds.RELATIONS
        ),
        "rescued": sum(t["exact"] and not prior["exact"] for t, prior in zip(rows, original)),
        "unassisted": sum(t["source"] != "proposal" for t in builder.history),
    }
    details = {
        "raw_and_decisions": builder.history,
        "features": effective.entries,
        "work": rows,
        "pairs": comp["cases"],
        "offline": local,
    }
    return summary, details


def run() -> tuple[Data, dict[str, Data]]:
    plan = release.validate()
    original = load(release.SUMMARY)
    require(
        original["protocol"] == digest(plan)
        and original["erratum"] == digest(load(release.ERRATUM)),
        "original changed",
    )
    results: dict[str, Data] = {}
    evidence: dict[str, Data] = {}
    for tag in release.ROUNDS:
        results[tag], evidence[tag] = round_again(plan["rounds"][tag], tag, original["rounds"][tag])
        print("Original", tag, "repaired", results[tag]["rescued"], flush=True)
    fixed = release.fixed()
    require(fixed == original["fixed"], "changed reference evidence")
    checks = release.gates(fixed, list(results.values()))
    return {
        "gates": checks,
        "source": digest(original),
        "rounds": results,
        "details": digest(evidence),
    }, evidence
