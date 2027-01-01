"""Offline, question-clustered analysis. Reads scored rows only, with no dependencies."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from hashlib import sha256
from itertools import combinations
import json
from math import comb, log, sqrt
from pathlib import Path
import re
from statistics import mean


LEVELS = ("simple", "multi", "open")
LABELS = dict(all="合并", simple="简单", multi="跨文件", open="开放", calibration="校准")
ARMS = "ABCDEVO"
PRIMARY = ("B-A", "D-C", "C-A", "D-B", "interaction")
CONTRASTS = {
    "B-A": {"B": 1, "A": -1},
    "D-C": {"D": 1, "C": -1},
    "C-A": {"C": 1, "A": -1},
    "D-B": {"D": 1, "B": -1},
    "interaction": {"D": 1, "C": -1, "B": -1, "A": 1},
    "B-E": {"B": 1, "E": -1},
    "V-A": {"V": 1, "A": -1},
    "O-V": {"O": 1, "V": -1},
}
OPTIONAL = {"B-E": "E", "V-A": "V", "O-V": "O"}
MEASURES = ("calls", "tokens", "cached", "ms")
FLAGS = ("ok", "submitted", "correct", "edited", "deferred")
TRUNCATED = re.compile(
    r"(?<![a-z])(?:length(?:_limit|_cap)?|truncat(?:e|ed|ion)|"
    r"max[_ -](?:output[_ -]|completion[_ -])?tokens?|output[_ -]limit)(?![a-z])|截断|输出长度上限",
    re.I,
)


def validate(rows):
    if not isinstance(rows, list) or not rows:
        raise ValueError("需要非空的 JSON 行数组")
    ids, keys, levels = set(), set(), {}
    required = {"id", "model", "task", "arm", "rep", "level", "error", *MEASURES, *FLAGS}
    for number, row in enumerate(rows, 1):
        def require(condition, message):
            if not condition:
                raise ValueError(f"第 {number} 行，{message}")

        require(isinstance(row, dict) and required <= row.keys(), "字段不全")
        for k in ("id", "model", "arm", "level"):
            require(isinstance(row[k], str) and row[k].strip(), f"{k} 应为非空字符串")
        require(isinstance(row["error"], str), "error 应为字符串")
        require(type(row["task"]) in (str, int) and str(row["task"]).strip(), "task 需为题号")
        require(type(row["rep"]) is int and row["rep"] in (1, 2), "重复编号仅允许 1 或 2")
        require(row["arm"] in (*ARMS, "K"), "未知实验臂")
        if row["arm"] == "K":
            require(row["level"] == "calibration" and row["rep"] == 1, "K 只允许一次校准")
        else:
            require(row["level"] in LEVELS, "主试验难度不合法")
        for k in FLAGS:
            require(type(row[k]) is bool, f"{k} 必须为布尔值")
        for k in MEASURES:
            x = row[k]
            require((type(x) is int and x >= 0) or (k != "calls" and x is None),
                    f"{k} 必须为非负整数，除 calls 外可为 null")
        task = str(row["task"])
        require(levels.setdefault(task, row["level"]) == row["level"], "同题有不同难度")
        key = row["model"], task, row["arm"], row["rep"]
        require(row["id"] not in ids and key not in keys, "重复的 id 或模型、题号、臂、重复组合")
        ids.add(row["id"])
        keys.add(key)


def average(items):
    values = list(items)
    return mean(values) if values else None


def metrics(rows):
    by_task = defaultdict(list)
    for row in rows:
        by_task[str(row["task"])].append(int(row["ok"]))
    counts = {k: sum(r[k] for r in rows) for k in FLAGS}
    counts.update(
        false_delivery=sum(r["submitted"] and not r["correct"] for r in rows),
        missed_delivery=sum(r["correct"] and not r["submitted"] for r in rows),
        unedited=len(rows) - counts["edited"],
        errors=sum(bool(r["error"]) for r in rows),
        truncated=sum(r["error"] != "note_length" and bool(TRUNCATED.search(r["error"]))
                      for r in rows),
    )
    resources = {}
    for key in MEASURES:
        known = [r[key] for r in rows if r[key] is not None]
        missing = len(rows) - len(known)
        total = sum(known)
        resources[key] = dict(known_sum=total, missing=missing,
                              per_ok=total / counts["ok"] if counts["ok"] and not missing else None)
    return dict(n=len(rows), tasks=len(by_task), **counts,
                raw_rate=counts["ok"] / len(rows) if rows else None,
                task_rate=average(mean(group) for group in by_task.values()),
                resources=resources)


def binomial_tail(k, n, p):
    """P(X >= k) for small integer n."""
    return sum(comb(n, i) * p**i * (1 - p)**(n - i) for i in range(k, n + 1))


def lower_limit(k, n):
    if k == 0:
        return 0.0
    lo, hi = 0.0, 1.0
    for _ in range(60):
        mid = (lo + hi) / 2
        if binomial_tail(k, n, mid) < .025:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def uncertainty(values, bound):
    pos, neg = sum(x > 0 for x in values), sum(x < 0 for x in values)
    n = pos + neg
    p = ci = mean_ci = None
    if n:
        p = min(1.0, 2 * binomial_tail(max(pos, neg), n, .5))
        ci = [lower_limit(pos, n), 1 - lower_limit(neg, n)]
    if values:
        d = mean(values)
        radius = bound * sqrt(2 * log(40) / len(values))
        mean_ci = [max(-bound, d - radius), min(bound, d + radius)]
    return dict(positive=pos, negative=neg, zero=len(values) - n,
                conditional_positive_ci95=ci, mean_hoeffding_ci95=mean_ci,
                sign_p=p, holm_p=None)


def holm(effects):
    # All-tie contrasts use 1 for family size only. Unmatched cells are excluded.
    family = sorted((e for e in effects if e["tasks"]),
                    key=lambda e: e["sign_p"] if e["sign_p"] is not None else 1)
    adjusted = 0
    for i, e in enumerate(family):
        if e["sign_p"] is not None:
            adjusted = max(adjusted, min(1, (len(family) - i) * e["sign_p"]))
            e["holm_p"] = adjusted
    return len(family)


def sign_change(x, y):
    return x is not None and y is not None and x * y < 0


def task_mean(pairs):
    groups = defaultdict(list)
    for task, value in pairs:
        groups[task].append(value)
    return average(mean(v) for v in groups.values())


def effect(index, models, name, level, blocks):
    """One model, or second minus first. Join on (task, rep) before subtraction."""
    weights = CONTRASTS.get(name, {name: 1})
    need = [(m, a) for m in models for a in weights]
    anchor = OPTIONAL.get(name, name if name in ARMS else None)
    paired = {key: [] for key in need}
    differences = defaultdict(dict)
    matched, missing, complete = [], [], []
    side = {m: [] for m in models}
    outcomes = Counter()
    for task, rep in blocks:
        block = index[task, rep]
        if anchor and not any((m, anchor) in block for m in models):
            continue
        if not any(m in models for m, _ in block):
            continue
        absent = [[m, a] for m, a in need if (m, a) not in block]
        if absent:
            missing.append(dict(task=task, rep=rep, missing=absent))
            continue
        for key in need:
            paired[key].append(block[key])
        deltas = {}
        for measure in ("ok", *MEASURES):
            if any(block[key][measure] is None for key in need):
                deltas[measure] = None
                continue
            parts = [sum(w * block[m, a][measure] for a, w in weights.items()) for m in models]
            deltas[measure] = parts[-1] - parts[0] if len(models) == 2 else parts[0]
            if measure == "ok":
                for m, part in zip(models, parts):
                    side[m].append((task, part))
        if len(need) == 2:
            plus, minus = need if len(models) == 1 else need[::-1]
            wins = block[plus]["ok"], block[minus]["ok"]
            outcomes[{(True, False): "win", (False, True): "loss",
                      (True, True): "both_ok", (False, False): "neither_ok"}[wins]] += 1
        differences[task][rep] = deltas["ok"]
        matched.append(dict(task=task, rep=rep, ids=[block[k]["id"] for k in need], **deltas))
        if name in PRIMARY and all((m, a) in block for m in models for a in "ABCD"):
            complete.append((task, deltas["ok"]))

    by_task = {k: mean(v.values()) for k, v in differences.items()}
    values = list(by_task.values())
    estimate = average(values)
    leave = {t: (sum(values) - v) / (len(values) - 1) for t, v in by_task.items()
             if len(values) > 1}
    both = [v for v in differences.values() if 1 in v and 2 in v]
    r1, r2 = [average(v[i] for v in both) for i in (1, 2)]
    sides = {m: task_mean(pairs) for m, pairs in side.items()}
    bound = sum(w for w in weights.values() if w > 0)
    if len(models) == 2 and name in CONTRASTS:
        bound *= 2
    resources = {}
    for metric in MEASURES:
        n_missing = sum(r[metric] is None for r in matched)
        resources[metric] = dict(
            missing_pairs=n_missing,
            delta=None if n_missing else task_mean((r["task"], r[metric]) for r in matched))
    # A reversal is descriptive. Recompute both sides on the same questions
    # after each deletion so that different coverage cannot create a sign flip.
    dual_loo = {}
    if len(models) == 2 and len(values) > 1 and name in CONTRASTS:
        for omitted in by_task:
            x, y = [task_mean((t, v) for t, v in side[m] if t != omitted) for m in models]
            dual_loo[omitted] = dict(estimates=[x, y], reversal=sign_change(x, y))
    return dict(
        models=list(models), contrast=name, level=level, tasks=len(values), pairs=len(matched),
        missing_pairs=len(missing), unmatched=missing, estimate=estimate, by_task=by_task,
        matched=matched, sides=sides,
        model_reversal=len(models) == 2 and sign_change(*sides.values()),
        model_reversal_leave_one_out=dual_loo,
        paired_arms=[dict(model=m, arm=a, **metrics(rows)) for (m, a), rows in paired.items()],
        pair_outcomes={k: outcomes[k] for k in ("win", "loss", "both_ok", "neither_ok")}
                      if len(need) == 2 else None,
        resources=resources, leave_one_out=leave,
        leave_range=[min(leave.values()), max(leave.values())] if leave else None,
        rep_estimates=[average(v[i] for v in differences.values() if i in v) for i in (1, 2)],
        common_reps=dict(tasks=len(both), estimates=[r1, r2], reversal=sign_change(r1, r2),
                         reversed_tasks=[t for t, v in differences.items()
                                         if sign_change(v.get(1), v.get(2))]),
        complete_abcd=dict(pairs=len(complete), estimate=task_mean(complete)) if name in PRIMARY else None,
        all_pairs_zero=all(r["ok"] == 0 for r in matched) if matched else None,
        **uncertainty(values, bound))


def summarize(rows):
    validate(rows)
    models = sorted({r["model"] for r in rows})
    group = defaultdict(list)
    index = defaultdict(dict)
    levels = {}
    for r in rows:
        model, task, rep = r["model"], str(r["task"]), r["rep"]
        group[model, r["arm"], r["level"]].append(r)
        if r["arm"] != "K":
            group[model, r["arm"], "all"].append(r)
            index[task, rep][model, r["arm"]] = r
            levels[task] = r["level"]
    blocks = {"all": sorted(index)}
    for level in LEVELS:
        blocks[level] = [b for b in blocks["all"] if levels[b[0]] == level]
    arms = [dict(model=m, arm=a, level=l, **metrics(group[m, a, l]))
            for m in models for a in "K" + ARMS for l in LABELS
            if (m, a, l) in group or (a == "K" and l == "calibration")]
    effects, gaps = [], []
    for subset in [(m,) for m in models] + list(combinations(models, 2)):
        names = list(CONTRASTS)
        if len(subset) == 2:
            names.extend(ARMS)
        for name in names:
            strata = {l: effect(index, subset, name, l, b) for l, b in blocks.items()}
            effects.extend(strata.values())
            for left, right in combinations(LEVELS, 2):
                low, high = strata[left]["estimate"], strata[right]["estimate"]
                if low is not None and high is not None:
                    gaps.append(dict(models=list(subset), contrast=name, levels=[left, right],
                                     estimates=[low, high], difference=high - low,
                                     reversal=sign_change(low, high)))
    family = holm(effects)
    return dict(
        rows=len(rows), models=models, levels=levels,
        error_counts=dict(sorted(Counter(r["error"] for r in rows if r["error"]).items())),
        truncated_ids=sorted(r["id"] for r in rows if TRUNCATED.search(r["error"])),
        arms=arms, effects=effects, level_differences=gaps, holm_family=family,
        columns=dict(estimate="题内重复均差再按题等权，单位为比例。两模型时为第二个减第一个",
                     sides="在相同配对集上分别估计每个模型的效应或合格率",
                     matched="ids 按 paired_arms 顺序。各数值为该配对上线性对比的差",
                     missing_pairs="仅计算可见候选块，B-E 以 E、V-A 以 V、O-V 以 O 的出现为准",
                     conditional_positive_ci95="非零题中正向概率的精确条件区间",
                     mean_hoeffding_ci95="独立题有界均差的保守区间",
                     level_differences="第二个难度减第一个难度，题集不同，只作描述"),
    )


def fmt(x, digits=2):
    return "—" if x is None else f"{x:.{digits}f}"


def pp(x):
    return "—" if x is None else f"{x * 100:+.1f}" if x else "0"


def span(interval, convert=pp):
    return "—" if interval is None else " 至 ".join(map(convert, interval))


def clean(text):
    return str(text).replace("|", "\\|").replace("\n", " ").replace("\r", " ")


def label(name):
    return "交互" if name == "interaction" else name.replace("-", "−")


def table(lines, titles, values):
    def line(row):
        return "| " + " | ".join(map(clean, row)) + " |"
    lines.extend([line(titles), line(["---"] * len(titles))])
    lines.extend(line(row) for row in values)
    lines.append("")


def usage(resource):
    known = f'{resource["known_sum"]:,}'
    return known + (f'（缺 {resource["missing"]}）' if resource["missing"] else "")


def outcome_summary(item):
    return [item["arm"], LABELS[item["level"]], f'{item["tasks"]} / {item["n"]}',
            f'{item["ok"]} / {item["n"]}' if item["n"] else "—",
            "—" if item["task_rate"] is None else f'{100 * item["task_rate"]:.1f}%',
            f'{item["submitted"]} / {item["correct"]}',
            f'{item["false_delivery"]} / {item["missed_delivery"]}',
            f'{item["deferred"]} / {item["unedited"]}',
            f'{item["errors"]} / {item["truncated"]}']


def resource_summary(item):
    out = [item["arm"], LABELS[item["level"]]]
    for metric in MEASURES:
        r = item["resources"][metric]
        out.append(usage(r) + " / " + fmt(r["per_ok"]))
    return out


def inference_row(e):
    p = e["pair_outcomes"]
    outcomes = " / ".join(map(str, p.values())) if p else "—"
    sides = " / ".join(fmt(g["resources"]["calls"]["per_ok"]) for g in e["paired_arms"])
    if len(e["models"]) == 2:
        sides = " / ".join(pp(e["sides"][m]) for m in e["models"])
    return [label(e["contrast"]), f'{e["tasks"]} / {e["pairs"]} / {e["missing_pairs"]}',
            pp(e["estimate"]), f'{e["positive"]} / {e["negative"]} / {e["zero"]}',
            outcomes, sides, fmt(e["resources"]["calls"]["delta"])]


def sensitivity_row(e):
    equal = e["all_pairs_zero"]
    flag = "每对差为零" if equal else "净差抵消" if not e["estimate"] else ""
    both = e["common_reps"]
    if both["reversal"]:
        flag += " 重复异号"
    if e["model_reversal"]:
        flag += " 模型异号"
        loo = e["model_reversal_leave_one_out"]
        if loo:
            flag += f'（删题后仍异号 {sum(q["reversal"] for q in loo.values())}/{len(loo)}）'
    if both["reversed_tasks"]:
        flag += f' {len(both["reversed_tasks"])} 题重复异号'
    return [label(e["contrast"]), span(e["leave_range"]),
            " / ".join(map(pp, e["rep_estimates"])),
            " / ".join(map(pp, both["estimates"])) + f'（{both["tasks"]}题）',
            pp(e["complete_abcd"]["estimate"]) if e["complete_abcd"] else "—",
            span(e["mean_hoeffding_ci95"]), span(e["conditional_positive_ci95"], fmt),
            fmt(e["sign_p"], 4) + " / " + fmt(e["holm_p"], 4), flag.strip() or "—"]


def effect_section(lines, effects, cross_model):
    all_effects = [e for e in effects if e["level"] == "all"]
    observed = [e for e in all_effects if e["tasks"]]
    omitted = [label(e["contrast"]) for e in all_effects if not e["tasks"]]
    if omitted:
        lines.extend(["没有完整配对的对比为 " + "、".join(omitted) + "。", ""])
    if not observed:
        return
    if cross_model:
        lines.extend(["两侧数值依标题中的模型先后顺序列出，差为后者减前者。单臂两侧是合格率百分数，"
                      "干预两侧是同一交集上的题均效应。", ""])
    else:
        lines.extend(["请求 / 件只看该行配齐的路径，依对比式从左至右排列。交互按 D、C、B、A 排列。", ""])
    table(lines, ["比较", "题 / 齐对 / 缺对", "差（百分点）", "正 / 负 / 平题",
                  "独赢 / 独输 / 同成 / 同败", "两模型各自值" if cross_model else "各臂请求 / 件",
                  "题均请求差"], map(inference_row, observed))
    table(lines, ["比较", "删一题范围", "重复 1 / 2", "同题重复 1 / 2", "四臂齐全",
                  "均差保守界", "正向概率区间", "方向 p / Holm", "敏感性"],
          map(sensitivity_row, observed))
    lookup = {(e["contrast"], e["level"]): e for e in effects}

    def entry(name, level):
        e = lookup[name, level]
        if not e["tasks"]:
            return "—"
        return pp(e["estimate"]) + f'（{e["tasks"]}题）' + ("＊" if e["model_reversal"] else "")

    by_level = []
    for e in observed:
        name = e["contrast"]
        signs = [lookup[name, l]["estimate"] for l in LEVELS]
        flip = any(sign_change(x, y) for x, y in combinations(signs, 2))
        by_level.append([label(name), *(entry(name, l) for l in LEVELS),
                         "异号" if flip else "—"])
    table(lines, ["比较", "简单", "跨文件", "开放", "难度间"], by_level)


def report(result):
    lines = [
        "# 强制计划与常驻材料的交叉盲测",
        "",
        f'共 {result["rows"]} 条评分记录，{len(result["models"])} 个模型，'
        f'{len(result["levels"])} 道主试验题。重复采样按原题合并。校准单列。',
        "",
        "A、C 直接完成，B、D 先独立做一次短计划。A、B 给最少材料，C、D 增加冗余材料。"
        "B−A 与 D−C 同时包含额外调用的影响。交互等于 (D−C)−(B−A)。"
        "B−E 控制额外准备机会，V−A 比较等义长短，O−V 比较近似等长的语气。",
        "",
        "先在同题同重复上配齐所需臂，再在题内取平均，最后题间等权。差以百分点表示，"
        "正值有利于减号左侧。缺对只统计可见样本，附加对照依次以 E、V、O 出现为准。"
        "破折号表示没有可计算值。任务切片不同的效应不能直接拼成交互。",
        "",
    ]
    overview = {(e["models"][0], e["contrast"]): e for e in result["effects"]
                if len(e["models"]) == 1 and e["level"] == "all"}
    if result["levels"]:
        lines.extend(["## 五个主比较的题均差（百分点）", "",
                      "括号中是完整配对的题数。交互只在同一重复的四臂齐全时计算。", ""])

        def cell(m, name):
            e = overview[m, name]
            return f'{pp(e["estimate"])}（{e["tasks"]}）' if e["tasks"] else "—"

        table(lines, ["模型", *(label(c) for c in PRIMARY)],
              ([m, *(cell(m, c) for c in PRIMARY)] for m in result["models"]))
        pooled = [e for e in result["effects"] if len(e["models"]) == 2 and e["level"] == "all"
                  and e["contrast"] in PRIMARY and e["tasks"]]
        if pooled:
            flips = [e for e in pooled if e["model_reversal"]]
            stable = [e for e in flips if e["model_reversal_leave_one_out"] and
                      all(item["reversal"] for item in e["model_reversal_leave_one_out"].values())]
            lines.extend([f'跨模型共同样本上，{len(pooled)} 个可比较的主对比中有 {len(flips)} 个方向相反，'
                          f'其中 {len(stable)} 个在每次删去一道题后仍异号。单题对比无法做删题检查。'
                          "这些比较共享题目，不能视为独立发现。", ""])
    lines.extend([
        "## 校准与实际交付", "",
        "K 预期每个模型四题各一次。校准样本很少，未按结果划定模型强弱。合格按独立评分 ok。"
        "误交指已提交但副本不正确，漏交指副本正确却未提交。暂缓、未编辑、报错与截断可重叠。"
        "截断按服务回报识别，收到完整便笺后超出 900 字符的 note_length 只算报错。"
        "无法据此判断改坏、合理暂缓或越权。",
        "",
    ])
    table(lines, ["模型", "实测题 / 预期", "合格", "总请求", "请求 / 合格件"],
          ([a["model"], f'{a["tasks"]} / 4', a["ok"] if a["n"] else "—",
            usage(a["resources"]["calls"]) if a["n"] else "—",
            fmt(a["resources"]["calls"]["per_ok"])] for a in result["arms"] if a["arm"] == "K"))
    lines.extend([
        "物理请求、token、缓存 token 和模型毫秒均含失败路径。表中各栏为已知总量与每合格件用量，"
        "缺失行数另标。零合格或该项缺失时不算单位用量。缓存与总量不相加。模型时间不含本地执行等待。",
        "",
        "### 配对表读法",
        "",
        "正负平按题均差计，独赢等四项按完整重复对计。删一题范围和重复切片仅作敏感性检查。"
        "同题重复只取两次都完整的原题。四臂齐全列重算五个主差。每对差为零指结局对比为零，"
        "交互为零时各臂仍可能不同。星号标出同一难度内两个模型干预方向相反的情形。",
        "",
    ])
    for model in result["models"]:
        lines.extend([f"## {clean(model)}", ""])
        arms = [a for a in result["arms"] if a["model"] == model and a["n"]]
        table(lines, ["臂", "层", "题 / 路径", "合格 / 路径", "题均合格率",
                      "提交 / 正确副本", "误交 / 漏交", "暂缓 / 未编辑", "报错 / 截断"],
              map(outcome_summary, arms))
        table(lines, ["臂", "层", "请求", "token", "缓存 token", "模型毫秒"],
              map(resource_summary, arms))
        effect_section(lines, [e for e in result["effects"] if e["models"] == [model]], False)
    for x, y in combinations(result["models"], 2):
        lines.extend([f"## 模型对照 · {clean(x)} 与 {clean(y)}", ""])
        effect_section(lines, [e for e in result["effects"] if e["models"] == [x, y]], True)
    lines.extend([
        "## 区间与解释边界", "",
        "均差表列出独立有界题贡献下逐项 95% Hoeffding 保守界。正向概率区间是非零题中方向为正的"
        "双侧 95% Clopper–Pearson 条件区间。它不估计效应大小。方向 p 按题独立换号，检验正负等可能。"
        "正向概率的共同性、独立性与可交换性均为假设。全平时方向未定义。",
        "",
        f'Holm 家族含 {result["holm_family"]} 项有配对的合并、分层、附加及跨模型检验。'
        "全平项按 1 占位。区间未经多重校正。分层详情、共同样本、逐题差值、缺口和全部调整值见 "
        "[summary.json](summary.json)。同仓库相关性无法从题号识别，样本少且覆盖不均时仅作描述。",
        "",
        "异号提示可能反转，未检出差异不能证明等效。没有授权的非劣界、风险上限或费用单价。"
        "任务层之间是不同题集，模型间还可能同时改变训练和服务配置。结果不足以识别能力的因果作用，"
        "也无法从缺失记录推断未登记的尝试。",
        "",
    ])
    return "\n".join(lines)


def run(source, target):
    data = source.read_bytes()
    result = summarize(json.loads(data))
    result["input_sha256"] = sha256(data).hexdigest()
    result["plan_sha256"] = sha256(Path(__file__).with_name("PLAN.md").read_bytes()).hexdigest()
    encoded = json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    markdown = report(result)
    target.mkdir(parents=True, exist_ok=False)
    (target / "summary.json").write_text(encoded, encoding="utf-8", newline="\n")
    (target / "REPORT.md").write_text(markdown, encoding="utf-8", newline="\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scored", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    try:
        run(args.scored, args.output)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
