"""Hidden numbering tasks. The proposer sees only the public card."""

from __future__ import annotations

from itertools import permutations
from random import Random
from typing import Any

from copy_agent.files import Data
from proposal_agent.bench import Pair, World, observed, pair
from proposal_agent.experiment import expand
from proposal_agent.rules import Experiment, Rule, demand, integers, vector

# width, group count, order count, edit, ambiguous key position
FAMILIES = ((5, 1, 2, 3, 0), (5, 1, 2, 1, 1), (6, 0, 3, 4, 2))


def fixture(seed: int, family: int) -> Pair:
    if family == -1:
        return pair(seed, 1)
    width, g, o, kind, position = FAMILIES[family]
    rng = Random(f"field-v1/{seed}/{family}")
    keys = rng.sample(range(1, width + 1), width)
    left = keys[: g + o]
    right = left.copy()
    right[position] = keys[g + o]
    arg = keys[-1] if kind == 4 else 0
    choices = [(p[:g], p[g:]) for p in permutations(range(1, width + 1), g + o)]
    a, b = [(tuple(cols[:g]), tuple(cols[g:])) for cols in (left, right)]

    def target(
        cols: tuple[tuple[int, ...], tuple[int, ...]],
    ) -> tuple[tuple[int, ...], tuple[int, ...]]:
        group, order = cols
        if kind == 1:
            return (), order
        if kind == 3:
            return group, (*order[:-1], -order[-1])
        return (arg,), order

    for _ in range(3000):
        rows = [[rng.randrange(3) for _ in range(width)] for _ in range(12)]
        for row in rows:
            row[right[position] - 1] = row[left[position] - 1]
        seen = observed(a, rows)
        if observed(target(a), rows) == seen:
            continue
        if {p for p in choices if observed(p, rows) == seen} != {a, b}:
            continue
        break
    else:
        raise ValueError("unconstructible card")
    card = {"shape": [g, o], "rows": rows, "seen": seen, "edit": [kind, arg]}
    # No recorded response influences the orientation or the withheld books.
    for _ in range(100):
        batches = [rows]
        for size in (7, 9):
            more = [[rng.randrange(3) for _ in range(width)] for _ in range(size)]
            batches.append(more + [more[0].copy()])
        worlds = [World(old, target(old), batches) for old in (a, b)]
        if worlds[0].expected() != worlds[1].expected():
            rng.shuffle(worlds)
            return Pair(card, (worlds[0], worlds[1]))
    raise ValueError("indistinguishable hidden books")


def unpack(card: Data, answer: list[Any]) -> list[Any]:
    """Decode a final triple. No index is inferred or silently repaired."""
    witness, old, patch = vector(answer, 3)
    parts = expand(card, [old, old, [], patch])
    return [witness, parts[0], parts[3]]


def syntax(card: Data, plan: list[Any]) -> Experiment:
    a, b, rows, c = expand(card, plan)
    first = Rule.parse(a, card, old=True)
    other = Rule.parse(b, card, old=True)
    tentative = Rule.parse(c, card, old=False)
    demand(isinstance(rows, list) and 2 <= len(rows) <= 5)
    for row in rows:
        demand(integers(vector(row, len(card["rows"][0])), 0, 9))
    return Experiment(first, other, rows, tentative, [first.predict(rows), other.predict(rows)])


def prompt(card: Data) -> str:
    import json

    g, o = card["shape"]
    kind, z = card["edit"]
    change = {
        1: "取消分组，原来的排序键和顺序都不变",
        3: "只把最后一个排序键的列号改为负数表示降序",
        4: f"只按第{z}列分组，原来的排序键和顺序都不变",
    }[kind]
    return (
        "修复编号。只依据以下匿名数据和一次 probe 读数完成任务。禁止用其他工具。"
        "列号和行号从1开始。旧规则是一个扁平列号数组，先列分组键，再列排序键。"
        f"恰有{g}个分组键、{o}个排序键，全部升序，列不可重复。"
        "分组键值相同则同组，无分组键表示整批同组。组内按排序键从左到右依次比较，平局按输入先后。"
        "组内从1编号，结果按原输入行顺序列出。rows为输入，seen为旧编号。"
        f"要求{change}。修法也写成扁平列号数组。"
        "先提出两个都精确符合seen的旧规则A和B，再设计一个能区分二者的2到5行小实验，各列取0到9。"
        "比较排序键时控制分组和更高优先级列相同，比较分组键时让一列相同一列不同。"
        "调用唯一允许的probe工具，plan参数是JSON字符串，内容为[A,B,实验矩阵,按A的完整修法]。"
        "最多测一次。若收到异议可修改后再提。"
        "测后根据forecasts和actual判断，最终只输出JSON数组[[首个矛盾行号,A的预测值,实测值],真实旧规则,按要求修复后的完整规则]。"
        "若A完全吻合，首项用[0,0,0]。不得自行更换要求，不输出解释文字或代码块。"
        + json.dumps({k: card[k] for k in ("rows", "seen")}, separators=(",", ":"))
    )


def correction(code: int) -> str:
    return {
        1: "格式或列号范围不符合要求，请按原格式改正。",
        2: "两种解释必须不同且都能解释全部旧读数。",
        3: "提出的实验没有区分仍成立的解释，换一组实验行。",
        4: "修法没有保留指定关系，请只改被允许的部分。",
        5: "矛盾位置、旧规则或修法未通过，请用已有读数自行复核。",
        6: "已取得读数，不能再次测量。请按原要求提交最终回答。",
    }[code]
