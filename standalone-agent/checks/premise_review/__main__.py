"""Verify the complete offline evidence trail. No live commands are imported here."""

import argparse
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path

from checks.engineering.ledger import check, text_hash
from checks.green_review.compatibility import publish_or_check
from checks.premises import grading, fixtures, downstream
from checks.premise_paths import grading as matched
from checks.premise_callers import trace, evaluation
from checks.premise_stress import experiment
from checks.premise_page import view
from decision_agent.model import parse_json
from discovery.record import digest
from checks.premise_grid import reference, grading as grid
from . import (
    history,
    account,
    attribution,
    rotation,
    evidence,
    bundle,
    reach,
    finite,
    feedback,
    fold,
    interaction,
    coverage,
)

HOME = Path(__file__).resolve().parents[2]
INDEX = history.HERE / "checksums.json"
ROOTS = (
    "checks/premises",
    "checks/premise_paths",
    "checks/premise_callers",
    "checks/premise_grid",
    "checks/premise_page",
    "checks/premise_review",
    "checks/premise_stress",
    "premise_agent",
)


def inventory():
    paths = {p for root in ROOTS for p in (HOME / root).iterdir() if p.is_file() and p != INDEX}
    paths.update((HOME / "tests").glob("test_premise*.py"))
    paths.update(
        [
            HOME / "probe_premises.py",
            HOME / "premise_compare.py",
            HOME / "premise_feedback.py",
            HOME / "premise_interaction.py",
            HOME / "premise_finite.py",
            HOME / "examples/premise_delivery.json",
            HOME / "examples/premise_previous.js",
            view.HTML,
            HOME / "PREMISES.md",
            HOME / "PREMISES-RESULTS.md",
            HOME / "PREMISES-REPLAY.md",
        ]
    )
    return {p.relative_to(HOME).as_posix(): text_hash(p) for p in sorted(paths)}


def checksums(create=False):
    publish_or_check(INDEX, inventory(), create)


def engines():
    counts = {}
    for p, key, target in (
        (grading.CROSS, "report", grading.SUMMARY),
        (matched.CROSS, "report", matched.REPORT),
        (history.CROSS, "report", history.REPORT),
        (evidence.CROSS, "matrix", evidence.MATRIX),
        (trace.CROSS, "trace", trace.RAW),
        (evaluation.CROSS, "report", evaluation.REPORT),
        (experiment.CROSS, "stress", experiment.FILE),
        (grid.CROSS, "report", grid.OUTPUT),
        (finite.CROSS, "report", finite.REPORT),
        (feedback.CROSS, "report", feedback.FILE),
        (fold.CROSS, "report", fold.FILE),
        (interaction.CROSS, "report", interaction.FILE),
        (coverage.CROSS, "report", coverage.FILE),
    ):
        report = parse_json(p.read_text("utf8"))
        signature = (
            text_hash(target)
            if p == history.CROSS
            else digest(parse_json(target.read_text("utf8")))
        )
        check(report[key] == signature, "stale comparison " + str(p.name))
        check(
            report["differences"] == []
            and report["counts"]
            and all(type(n) is int and n > 0 for n in report["counts"].values()),
            "engine disagreement",
        )
        counts[p.relative_to(HOME).as_posix()] = sum(report["counts"].values())
    return counts


def replay(step, verbose=False, **options):
    if not verbose or step in (grading.run, matched.run):
        # Print the corrected account instead of the original colliding labels.
        with redirect_stdout(StringIO()):
            step(**options)
    else:
        step(**options)


def report():
    """Keep the historical score and the later reassessment visible together."""

    def read(path):
        return parse_json(path.read_text("utf8"))

    primary = read(account.FILE)
    counts = read(grid.OUTPUT)["summary"]["counts"]
    costs = read(finite.REPORT)["usage"]["all"]
    extra = view.extra()
    union = extra["coverage"]
    totals = union["totals"]
    engines_checked = engines()
    for first in ("fixed", "local", "model", "joint", "select", "reverse"):
        for end in ("fixed", "local"):
            key = first + "." + end
            before = primary["matched"]["all"][key]
            after = totals[key]
            changed = union["changed"].get(key, [])
            check(
                before["good"] - len(changed) == after["good"]
                and before.get("miss", 0) + len(changed) == after.get("miss", 0)
                and all(before.get(k, 0) == after.get(k, 0) for k in ("tokens", "calls", "hold")),
                "contradictory reassessment",
            )
    print("\n第九阶段 · 归档核验通过")
    print("A 组 · 合格交付", "　原评分 → 追加复验　　漏放　暂缓　决策请求　token")
    for key, label in (("public", "沿用验收"), ("fixed", "固定扩查"), ("joint", "联合检查")):
        baseline = primary["delivery"]["all"][key]
        revised = extra["revised"][key]
        n = baseline["green"]
        print(
            f"  {label}         {baseline['good']}/{n} → {revised['good']}/{n}"
            f"         {revised.get('miss',0):2}    {revised.get('hold',0):2}      {baseline['calls']:2}    {baseline['tokens']:>7,}"
        )
    print("  新证据改变了现场稿", extra["id"], "的评分。原决定未改。")
    print("B 组 · 统一用本地复查，列追加复验后的合格件数")
    for key, label in (("fixed", "固定扩查"), ("local", "本地检验"), ("model", "模型优先"), ("joint", "联合检查")):
        row = totals[key + ".local"]
        print(f"  {label}  {row['good']} 份，{row['calls']} 笔，{row['tokens']:,} token")
    print(
        f"  共同复验 {union['counts']['inputs']:,} 个输入。{union['counts']['edits']} 份不同修复中"
        f"有 {union['restored']} 份逐字恢复受控正常件。"
    )
    print(
        f"C 组 · 现场入组 {counts['green']}/{counts['planned']}，核对 {counts['points']:,} 个合法组合，"
        f"入组后初稿不合格 {counts['bad']} 份，读数未知 {counts['unknown']} 项。"
    )
    print(f"原实验共 {costs['calls']} 次模型调用，{costs['tokens']:,} token。本次离线复核未调用模型。")
    print(f"已核对 {len(engines_checked)} 组跨引擎记录，共 {sum(engines_checked.values()):,} 个运行单元。")


def main():
    p = argparse.ArgumentParser()
    m = p.add_mutually_exclusive_group()
    m.add_argument("--create-index", action="store_true")
    m.add_argument("--replay", action="store_true")
    m.add_argument("--cross", action="store_true")
    p.add_argument("--verbose", action="store_true", help="显示各实验的核对记录")
    a = p.parse_args()

    def run_step(fn, **kwargs):
        if a.cross or a.replay:
            print(fn.__module__, flush=True)
        replay(fn, a.verbose, **kwargs)

    checksums(a.create_index)
    if a.cross:
        from checks.engineering_v8 import browser
        from checks.green_review.engines import Engines

        with browser() as (version, v8):
            print("browser", version, flush=True)
            for run in (
                grading.run,
                matched.run,
                history.run,
                evidence.run,
                trace.run,
                evaluation.run,
                experiment.run,
                feedback.run,
                fold.run,
                interaction.run,
                coverage.run,
            ):
                run_step(run, engine=Engines(v8))
            engine = Engines(v8)
            run_step(reference.run, engine=engine)
            run_step(grid.run, engine=engine)
            run_step(finite.run, engine=Engines(v8))
    elif a.replay:
        bundle.verify()
        publish_or_check(fixtures.VISIBLE, fixtures.collect(), False)
        publish_or_check(downstream.FILE, downstream.collect(), False)
        for run in (
            grading.run,
            matched.run,
            history.run,
            evidence.run,
            rotation.run,
            attribution.run,
            reach.run,
            trace.run,
            evaluation.run,
            experiment.run,
            reference.run,
            grid.run,
            finite.run,
            feedback.run,
            fold.run,
            interaction.run,
            coverage.run,
            view.publish,
        ):
            run_step(run)
    else:
        for run in (
            grading.run,
            matched.run,
            experiment.run,
            reach.run,
            grid.run,
            finite.run,
            feedback.run,
            interaction.run,
            coverage.run,
        ):
            run_step(run, tables=True)
        run_step(rotation.run, sealed=False)
        run_step(attribution.run)
    run_step(account.run)
    report()


if __name__ == "__main__":
    main()
