"""Post-hoc contrasts on the sealed stage-five rows. No re-scoring or model access."""

from __future__ import annotations

from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
from typing import Any

from inquiry.agent import Inquiry

from .inquiry.cases import probes
from .inquiry.oracle import Data, Reference, require

HERE = Path(__file__).resolve().parent / "inquiry"
REPORT = "a1024428054ccff8ef61b0af9012fb25b94d404c1e36d83e3d681a356d037a5b"


def digest(value: Any) -> str:
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    return sha256(text.encode("utf8")).hexdigest()


def greedy_trace(ref: Reference, actual: Data) -> list[str]:
    """Replay the fixed balanced-split baseline on a particular hidden outcome."""
    worlds = ref.worlds
    trace: list[str] = []
    while not ref.common(worlds):
        options = []
        for x in ref.allowed:
            votes = sum(1 if x in w else -1 for w in worlds)
            if abs(votes) < len(worlds):
                options.append((abs(votes), ref.cost[x], x))
        require(options, "a feasible task became indistinguishable")
        x = min(options)[2]
        worlds = ref.fits(worlds, {x: actual[x]})
        trace.append(x)
    require(all((x in w) == bool(actual[x]) for w in worlds for x in ref.targets), "greedy error")
    return trace


def wrong_promise() -> list[Data]:
    """Give the same two environments a false guarantee, then revoke it."""
    rows = []
    for prefix in ("001", "0010"):
        for premise in ("at-most-two", "open"):
            agent = Inquiry(
                dict(task="screen", scope="control", size=10, premise=premise, budget=22, seen={})
            )
            while (out := agent.decide())["status"] == "ask":
                q = out["question"]
                reply = int(q["input"].startswith(prefix))
                agent.receive({"ticket": q["ticket"], "value": reply})
            rows.append(
                {
                    "trigger": prefix,
                    "premise": premise,
                    "status": out["status"],
                    "spent": out["spent"],
                    "delivered": out.get("answer"),
                }
            )
    return rows


def analyze() -> Data:
    seal = json.loads((HERE / "sealed.json").read_text(encoding="utf8"))
    report = json.loads((HERE / "summary.json").read_text(encoding="utf8"))
    require(digest(report) == REPORT and digest(seal) == report["seal"], "unrecognized report")
    cross: Counter[str] = Counter()
    families: dict[str, Counter[str]] = {}
    cost: Counter[str] = Counter()
    twin: Counter[str] = Counter()
    target: Counter[str] = Counter()
    matched: Counter[str] = Counter()
    for key, config in seal["rounds"].items():
        data = (HERE / f"round-{key}.jsonl").read_text(encoding="utf8")
        rows = [json.loads(line) for line in data.splitlines()]
        require(digest(rows) == report["rounds"][key]["digest"], "different evidence")
        cards = [r for r in rows if "traces" in r]
        for row, (family, task, worlds) in zip(cards, probes(config["seed"]), strict=True):
            require(row["public"] == task and row["task"] == family, "unmatched public task")
            ref = Reference(task)
            require(
                all(frozenset(x for x, v in w.items() if v) in ref.worlds for w in worlds),
                "bad truth",
            )
            if family == "paired":
                missing = ref.allowed - task["seen"].keys()
                cheap = min(missing, key=lambda x: (ref.cost[x], x))
                split = {x for x in missing if worlds[0][x] != worlds[1][x]}
                require(2 * len(split) == len(missing), "different twin proportions")
                require(all(len(t) == 1 and t[0][0] in split for t in row["traces"]), "bad split")
                twin["cards"] += 1
                twin["cheapest_separates"] += int(cheap in split)
                twin["cheapest_cost"] += ref.cost[cheap]
                twin["agent_cost"] += row["minimum"]
            if family == "target":
                # Keep all hypotheses, target values, prices and visible rows.
                # Even this restricted control may infer and omit a target.
                require(ref.allowed == ref.domain and len(worlds) == 1, "target design changed")
                direct = Reference(dict(task, blocked=sorted(ref.domain - ref.targets)))
                fee = direct.minimum(direct.worlds)
                require(row["minimum"] <= fee <= task["budget"], "target ceiling")
                target["cards"] += 1
                target["only_targets_ceiling"] += int(fee)
                target["all_inputs_ceiling"] += row["minimum"]
                target["lower_ceiling"] += int(row["minimum"] < fee)
                target["used_proxy"] += int(
                    any(x not in ref.targets for x, _, _ in row["traces"][0])
                )
                direct.minimum.cache_clear()
            if row["status"] in ("ask", "settled"):
                require(row["greedy"] <= task["budget"], "greedy not feasible in this sample")
                cost["feasible_cards"] += 1
                cost["lower_ceiling"] += int(row["greedy"] > row["minimum"])
                cost["agent_ceiling"] += row["minimum"]
                cost["greedy_ceiling"] += row["greedy"]
            for old, end, path, world in zip(
                row["old"], row["outcomes"], row["traces"], worlds, strict=True
            ):
                change = old["result"] + "_to_" + end
                cross[change] += 1
                sub = families.setdefault(family, Counter())
                sub[change] += 1
                sub["old_cost"] += old["spent"]
                paid = sum(step[2] for step in path)
                sub["agent_cost"] += paid
                require(all(v == world[x] and f == ref.cost[x] for x, v, f in path), "trace")
                if end == "stopped":
                    require(not path and row["status"] in ("blocked", "over_budget"), "stop")
                    continue
                trace = greedy_trace(ref, world)
                other = sum(ref.cost[x] for x in trace)
                require(paid <= row["minimum"] and other <= row["greedy"], "cost overrun")
                matched["agent_cost"] += paid
                matched["greedy_cost"] += other
                matched["agent_reads"] += len(path)
                matched["greedy_reads"] += len(trace)
                matched["less" if paid < other else "more" if paid > other else "equal"] += 1
    return {
        "cross": dict(cross),
        "by_family": families,
        "twin_one_read": twin,
        "target_comparison": target,
        "false_guarantee": wrong_promise(),
        "feasible_worst_cases": cost,
        "feasible_realized": matched,
    }


if __name__ == "__main__":
    print(json.dumps(analyze(), indent=2, sort_keys=True))
