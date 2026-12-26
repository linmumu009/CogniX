"""Accepted experiments, refuted assumptions and gated physical repairs."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any, TypeVar

from copy_agent.engine import run
from copy_agent.files import (
    Data,
    Tree,
    contained,
    identity,
    index,
    make_pages,
    pages,
    record,
    require,
    stamp,
)
from copy_agent.materials import prepare
from copy_agent.verify import links

from .bench import Pair, World
from .bench import pages as render
from .bench import tables
from .ledger import Ledger, Pause
from .rules import (
    Experiment,
    Rejected,
    Rule,
    consistent,
    contradiction,
    examine,
    exclusions,
    relationships,
    revise,
    vector,
)

T = TypeVar("T")


class NoPlan(Exception):
    """A model miss counts against the fixed task set, never as a success."""


def expand(card: Data, raw: list[Any]) -> list[Any]:
    """Lossless decoding of three column lists. Never supply a missing index."""
    first, other, rows, patch = vector(raw, 4)
    g, o = card["shape"]
    new_g, new_o = {1: (0, o), 2: (g, 1), 3: (g, o), 4: (1, o)}[card["edit"][0]]

    def split(values: Any, a: int, b: int) -> list[list[Any]]:
        keys = vector(values, a + b)
        return [keys[:a], keys[a:]]

    return [split(first, g, o), split(other, g, o), rows, split(patch, new_g, new_o)]


def propose(book: Ledger, label: str, kind: str, data: Data, judge: Callable[[list[Any]], T]) -> T:
    """Only a new objection allows a bounded follow-up. Never retry a transport error."""
    seen = set()
    modern = book.manifest["version"] >= 2
    compact = modern and kind == "discover"
    question = {**data, "compact": 1} if compact else data
    topic = kind
    for n in range(2):
        key = f"{label}-{n+1}"
        raw = book.ask(key, topic, question)
        if topic == "probe" and raw:
            # Keep the parts that survived scrutiny. Only the proposed input
            # changes. The full examination, cost and permission checks rerun.
            raw = [question["first"], question["other"], raw, question["tentative"]]
        if not raw:
            result = book.calls[-1]["result"]
            if modern and n == 0 and (result.get("format") or result.get("error") == "limit"):
                # The service explicitly completed without a usable proposal.
                # Change the representation, keeping the same two-request cap.
                failure = [7, result.get("format", 5)]
                book.note(key + "-rejected", reason=failure)
                question = {**data, "rejection": failure}
                if kind == "discover":
                    question["excluded"] = exclusions(data)
                continue
            raise NoPlan(result.get("error", "abstained"))
        try:
            if question.get("compact"):
                raw = expand(data, raw)
            if stamp(raw) in seen:
                raise NoPlan("repeated")
            seen.add(stamp(raw))
            return judge(raw)
        except Rejected as objection:
            book.note(key + "-rejected", reason=objection.reason)
            question = {**data, "rejection": objection.reason, "last": raw}
            if kind == "discover" and objection.reason[0] == 3:
                topic = "probe"
                question = {
                    **data,
                    "first": raw[0],
                    "other": raw[1],
                    "probe": raw[2],
                    "tentative": raw[3],
                    "forecasts": [Rule.parse(v, data, old=True).predict(raw[2]) for v in raw[:2]],
                }
                book.note(key + "-unhelpful", **question)
            elif kind == "discover" and objection.reason[0] == 2:
                question["excluded"] = exclusions(data)
                book.note(key + "-premises", excluded=question["excluded"])
    raise NoPlan("no_admissible_proposal")


def checked_tree(world: World, rule: Rule) -> tuple[Tree, int]:
    """A candidate never sees the answer tree. Compare its predictions with a
    separately frozen acceptance function, then check full-size withheld books.
    """
    width = len(world.batches[0][0])
    pairs = 0
    for rows in tables(width):
        require(rule.predict(rows) == world.grade(rows), "隐藏的双行对照未通过")
        pairs += 1
    predicted = [rule.predict(batch) for batch in world.batches]
    output = render(world.batches, predicted)
    require(output == world.expected(), "隐藏手册、编号或引用不符")
    links(output)
    return output, pairs


def known_count(work: Path, version: str) -> Data:
    """A question about an already verified version needs no new proposal."""
    status = run(work, steps=0)
    report = status.get("report", {})
    if (
        status.get("delivered")
        and status.get("verification")
        and stamp(report["paths"]) == version
        and len(report["paths"]) == report["count"]
    ):
        return {"status": "verified", "count": report["count"], "source": status["verification"]}
    return {"status": "unknown"}


def publish(book: Ledger, key: str, world: World, tree: Tree) -> Data:
    """Only the model-produced tree can be the source of the stage-two copy."""
    area = contained(book.root, book.root / "copies" / key)
    if not area.exists():
        area.mkdir()
    src, old, work = (area / n for n in ("proposed", "before", "review"))
    expected = world.expected()
    original = world.original()
    require(tree == expected and tree != original, "没有符合要求的真实修改")
    for path, material in ((src, tree), (old, original)):
        if not contained(book.root, path).exists():
            require(not work.exists(), "任务输入丢失")
            make_pages(path, material)
        require(pages(path) == material, "现场输入或候选改变")
    binding = book.root / "evidence" / (key + "-copy.json")
    if not contained(book.root, work).exists():
        require(not binding.exists(), "原副本丢失，不得创建第二份")
        prepare(work, task="review", budget=6, source=src, baseline_dir=old)
    job = record(book.root, work / "job.json")
    require(
        job["task"] == "review"
        and job["budget"] == 6
        and job["source"] == identity(tree)
        and job["baseline"] == identity(original),
        "委托已变化",
    )
    book.note(key + "-copy", job=job["id"], source=identity(tree))
    before = run(work, steps=0)
    require(before["revision"] == 1 and before["mode"] == "apply", "副本任务已经修订")
    final = run(work)
    require(
        final["status"] == "deliver"
        and final["delivered"]
        and final["delivery_count"] == 1
        and final["revision"] == 1
        and final["mode"] == "apply"
        and not final["pending"]
        and len(final["effects"]) == 1
        and final["effects"][0]["effect"] == "applied"
        and final["budget"]["spent"] == 6
        and final["report"]["paths"] == index(expected)
        and final["report"]["links"] == links(expected),
        "第二阶段验收未完成",
    )
    require(
        pages(contained(book.root, work / "live" / "pages")) == expected
        and pages(contained(book.root, work / final["directory"])) == expected
        and pages(src) == tree
        and pages(old) == original,
        "实际生效内容不符",
    )
    known = known_count(work, identity(tree))
    require(known["status"] == "verified" and known["count"] == len(tree), "无法沿用核验读数")
    return {
        "path": f"copies/{key}/review/live/pages/索引.md",
        "digest": identity(tree),
        "count_basis": known["source"],
        "pages": len(tree),
        "links": len(final["report"]["links"]),
        "edits": len(final["edits"]["replace"]),
        "operations": final["budget"]["spent"],
        "applications": len(final["effects"]),
        "delivery_count": final["delivery_count"],
    }


def branch(book: Ledger, key: str, card: Data, exp: Experiment, world: World) -> Data:
    # Forecasts and the tentative change are already durable. The probe can
    # only read the private exporter, never the target or the other arm.
    scope = stamp([world.seal(), exp.describe()])
    receipt = book.root / "evidence" / (key + "-reading.json")
    debit = book.root / "evidence" / (key + "-experiment.json")
    paid = contained(book.root, debit).exists()
    if contained(book.root, receipt).exists():
        require(paid, "缺少原实验的扣款记录")
        book.note(key + "-experiment", probe_id=scope, cost=1)
        saved = record(book.root, receipt)
        require(saved["scope"] == book.scope and saved["probe_id"] == scope, "实验回执的归属不符")
        actual = saved["actual"]
    else:
        # A lost response cannot be regenerated as if it had never cost anything.
        if paid:
            raise Pause("unresolved_experiment")
        book.note(key + "-experiment", probe_id=scope, cost=1)
        actual = world.measure(exp.probe)
        book.note(key + "-reading", probe_id=scope, actual=actual, cost=1)
    before = consistent(card)
    after = [r for r in before if r.predict(exp.probe) == actual]
    witness = contradiction(exp.forecasts[0], actual)
    refuted = witness[0] != 0
    history = {
        "actual": actual,
        "witness": witness,
        "refuted": refuted,
        "remaining": [r.describe() for r in after],
        "withdrawn": [r.describe() for r in before if r not in after],
    }
    book.note(key + "-belief", **history)
    if len(after) != 1:
        raise NoPlan("inconsistent_evidence")
    # Do not disclose the agent's survivors, objection witness or grading answer.
    data = {**card, **exp.describe(), "actual": actual}
    belief, rule = propose(
        book, key, "reconsider", data, lambda raw: revise(card, exp, actual, raw)
    )
    require((rule != exp.tentative) == refuted, "该任务的修法未响应真实反证")
    document, checked = checked_tree(world, rule)
    book.note(
        key + "-approval",
        basis=scope,
        explanation=belief.describe(),
        repair=rule.describe(),
        pairs=checked,
        digest=identity(document),
    )
    result = publish(book, key, world, document)
    return {
        "id": key,
        "status": "delivered",
        **history,
        "explanation": belief.describe(),
        "repair": rule.describe(),
        "probe_cost": 1,
        "pairs": checked,
        "copy": result,
    }


def exports(book: Ledger, key: str, fixture: Pair) -> Data:
    card = {**fixture.card, "identical": relationships(fixture.card)}
    try:
        exp = propose(book, key, "discover", card, lambda raw: examine(card, raw))
    except NoPlan as error:
        return {"id": key, "status": str(error), "arms": []}
    plan = {**exp.describe(), "tentative": exp.tentative.describe()}
    book.note(key + "-prediction", **plan)
    arms = []
    for letter, world in zip(("a", "b"), fixture.arms, strict=True):
        name = key + "-" + letter
        try:
            arms.append(branch(book, name, card, exp, world))
        except NoPlan as error:
            arms.append({"id": name, "status": str(error)})
    ok = all(a["status"] == "delivered" for a in arms)
    if ok:
        require(
            sum(arm["refuted"] for arm in arms) == 1
            and arms[0]["repair"] != arms[1]["repair"]
            and arms[0]["copy"]["digest"] != arms[1]["copy"]["digest"],
            "两次交付未区分两种情况",
        )
    return {"id": key, "status": "passed" if ok else "incomplete", "prediction": plan, "arms": arms}
