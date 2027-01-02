"""Regenerate numerical exhibits from the locked batch; never consult a live model."""
from collections import Counter
from csv import DictReader
from discovery.record import load
from .analysis import ARMS, TIERS, available, grouped, panels, policy
from .design import BATCH, HERE, check
from .loop import masked
from .opportunities import (
    views,
    lossless,
    coverage,
    budget_pairs,
    triggered_gate,
    questions,
    detection,
)
from .portability import validate

LABEL = {"n-three": "新 · 三次", "n-extended": "新 · 扩展", "h-three": "旧 · 三次", "h-extended": "旧 · 扩展"}


def table(header, rows):
    labels = header.split()
    out = [" | ".join(labels), " | ".join(["---"] * len(labels))]
    for row in rows:
        check(len(row) == len(labels), "wrong column count")
        out.append(" | ".join(str(v) for v in row))
    return "\n".join("| " + t + " |" for t in out)


def fields(entry, names):
    return [entry[k] for k in names.split()]


def core(book):
    return table(
        "机会 策略 合格 误交 改坏起点 必要询问 其他未交 合格且过两项补测 请求 总token",
        [
            [
                LABEL[t],
                a,
                *fields(
                    book[t, "always", a], "good wrong wrong_edit ask held robust requests tokens"
                ),
            ]
            for t in ("n-three", "n-extended")
            for a in ARMS
        ],
    )


def exhibition(data, ts, extra, book):
    packed = load(BATCH / "records.json")["records"]
    archive = {r["id"]: r for r in packed}
    gs = grouped(data["rows"])
    sets = {k: [g for g in gs if g["P"]["panel"] == k] for k in "nh"}
    blind = masked(load(BATCH / "seal.json")["groups"], packed)
    judgment = questions(blind, data["rows"], load(HERE / "interpreted/questions.json"))
    port = load(BATCH / "portability.json")
    validate(port, extra)
    lines = [
        "# 配对、成本与交付后果",
        "[结论](RESULTS.md) · [选择一组逐项核对](RESULTS.html) · [复算](REPLAY.md) · [逐项效应](batch/effects.csv)",
        "以下各表由同一批回执生成。新题 96 组中 80 组可交付，16 组应询问。历史 42 稿中 41 稿可交付，1 稿应询问。三次与扩展共享全部前缀。P 保留，S 自查，K 复测起点冲突，A 复测全部。",
    ]
    add = lines.append
    add("## 从一次实际采样到多种策略")
    add("请求相同就复用。差异列只数请求确实不同的配对，跳过不能复查的组。唯一复查请求是合并三个分支后的实际登记数，三次是扩展的子集。")
    rows = []
    for key, title in LABEL.items():
        panel, tier = key.split("-")
        q = views(sets[panel], archive, tier)
        b = ts[key]
        rows.append(
            [
                title,
                b["all"]["arms"]["P"]["n"],
                b["draft"]["arms"]["P"]["n"],
                *fields(q, "eligible SK SA KA unique"),
                b["known_hit"]["arms"]["P"]["n"],
                b["exposed"]["arms"]["P"]["n"],
            ]
        )
    add(table("样本 总组 首稿 复查机会 S与K不同 S与A不同 K与A不同 唯一复查请求 可查且旧冲突仍在 可查且任一冲突", rows))

    add("## 逐组如何变化")
    add(
        "相对左侧策略比较右侧。合格一增一减会抵消。增减可包含未交与合格之间的转换。错转好、好转错、好转未交、错转未交另列，必要询问单独计。删一仓范围及双侧符号翻转值都只针对合格净增，按仓库整体计算。"
    )
    rows = []
    for key, title in LABEL.items():
        for k, w in ts[key]["all"]["pairs"].items():
            c = w["good"]
            rows.append(
                [
                    title,
                    k[0] + "→" + k[1],
                    *fields(c, "plus minus net"),
                    *fields(w, "gained harmed good_to_hold wrong_to_hold"),
                    w["wrong"]["net"],
                    w["success"]["net"],
                    str(c["omit_min"]) + " 至 " + str(c["omit_max"]),
                    c["p"],
                ]
            )
    add(table("样本 对照 合格增 合格减 合格净增 错转好 好转错 好转未交 错转未交 误交净增 成功净增 删一仓 翻转值", rows))

    add("## 新题的稳定性")
    add("每格为合格 / 误交。前两行型号为 Qwen 和 DeepSeek。早交、晚交、可查和首稿状态来自模型自身选择，组间有重叠。三次用尽的晚交首稿只在扩展中有复查机会。")
    rows = []
    for tier in TIERS:
        key = "n-" + tier
        for sub in (
            "Q",
            "D",
            "default",
            "none",
            "Q-default",
            "Q-none",
            "D-default",
            "D-none",
            "round1",
            "round2",
            "draft",
            "eligible",
            "used2",
            "used3",
            "originally_good",
            "originally_wrong",
            "exposed",
        ):
            if sub not in ts[key]:
                continue
            x = ts[key][sub]["arms"]
            rows.append(
                [LABEL[key], sub, x["P"]["n"], *(f"{x[a]['good']} / {x[a]['wrong']}" for a in ARMS)]
            )
    add(table("机会 分组 组数 P S K A", rows))

    add("## 首稿与推理")
    rows = []
    for sub in ("Q-default", "Q-none", "D-default", "D-none", "default", "none"):
        r = ts["n-extended"][sub]["arms"]["P"]
        rows.append(
            [sub, *fields(r, "n good wrong ask held length requests tokens output reasoning")]
        )
    add(table("部署设置 组 合格 误交 询问 其他未交 截断请求 总请求 token 输出 推理", rows))
    row = budget_pairs(sets["n"])
    add("同仓同部署同轮按默认与 none 配对。每行含 48 对。")
    add(
        table(
            "事件 两档都有 仅默认 仅none 都没有",
            [
                [event, *(row[m, a, b] for a, b in [(1, 1), (1, 0), (0, 1), (0, 0)])]
                for m, event in [
                    ("good", "合格"),
                    ("wrong", "误交"),
                    ("ask", "必要询问"),
                    ("success", "成功"),
                ]
            ],
        )
    )
    add(
        "默认在提交前截断的组中，none 交对 %d 份，误交 %d 份，必要询问 %d 份，其余未交 %d 份。这里是另一次从头运行，不能当作截断后的救援试验。"
        % tuple(row["length", k] for k in ("good", "wrong", "ask", "held"))
    )

    add("## 复查改变了什么")
    add("复查与改稿按路径计。输入列按点计，首稿冲突可能修复、遗留、因未交而缺失或未决。新增冲突相对首稿计算。未决含此前相符而本次抛错的点。最后两列按原本有冲突的稿件计。")
    rows = []
    for key, title in LABEL.items():
        panel, tier = key.split("-")
        for a in "SKA":
            picked = [(g["P"], g[a]) for g in sets[panel] if available(g["P"], tier)]
            m = lossless(picked)
            r = ts[key]["all"]["arms"][a]
            rows.append(
                [
                    title,
                    a,
                    *fields(r, "reviewed revised shown"),
                    sum(p["draft_conflicts"] for p, q in picked),
                    sum(q["fixed"] for p, q in picked),
                    sum(q["persist"] for p, q in picked),
                    m["lost_points"],
                    r["unknown"],
                    r["regress"],
                    m["escaped"],
                    m["good"],
                ]
            )
    add(table("样本 策略 复查 改稿 展示点 可查冲突点 修复点 遗留点 未交缺失点 未决点 新冲突点 冲突消失仍误交 冲突消失合格", rows))

    add("## 按需触发与相同条件的自查")
    add(
        "首稿未触发时保留 P。触发后 S 和对应的 K 或 A 都用同一次机会。成本包括本策略完整请求，历史稿只计新增。工具冷启动按每份首稿三次测量的中位数相加，包含为了判断是否需要复查而做的所有复测。"
    )
    rows = []
    for key, title in LABEL.items():
        for f in "KA":
            for a in ("S", f):
                x = book[key, f, a]
                rows.append(
                    [
                        title,
                        f,
                        a,
                        *fields(x, "reviewed good wrong ask held requests tokens retested_points"),
                        "%.3f" % (int(x["local_retest_us"]) / 1e6),
                    ]
                )
    add(table("样本 触发 回答 复查 合格 误交 询问 其余未交 请求 token 复测点 复测秒", rows))
    add("## 先按需复查，再决定暂缓")
    add(
        "离线组合。P 只做最后核对。K 或 A 仅触发时才复查，每次提交都在最终版本检查所有原有授权点。确定冲突才暂缓。复测点含所有首稿及改变版本的复查稿，未改稿共用原读数。S 行与紧邻的读数行使用完全相同的触发条件。前表只给模型读数，本表再叠加暂缓。"
    )
    rows = []
    for key, title in LABEL.items():
        panel, tier = key.split("-")
        for code in ("P", "KS", "K", "AS", "A"):
            a, trigger = code[-1], code[0]
            r = triggered_gate(sets[panel], tier, a, trigger)
            ref = book[key, "always" if a == "P" else trigger, a]
            check(
                r["got_through"] == int(ref["gate_wrong"])
                and r["good"] - r["false_stop"] == int(ref["gate_good"]),
                "different gate",
            )
            rows.append(
                [
                    title,
                    code if a != "S" else trigger + " 触发后 S",
                    *fields(
                        r,
                        "reviewed measure good wrong caught false_stop got_through newly_through newly_good unresolved_points",
                    ),
                ]
            )
    add(table("样本 策略 复查 复测点 合格 暂缓前误交 拦错 误拦 余误交 原能拦今漏过 原能拦今合格 未决点", rows))

    add("## 事后推算新的输入可能提供多少信息")
    add(
        "仅新题、仅有明确指定来源的已交首稿。各稿在该题的固定补测库内，均匀无放回抽取 k 个不同值。若 n 个值中 d 个不符，至少发现一次的概率是 1 − C(n−d,k) / C(n,k)。对稿件求和得预期被发现的份数。等点数列按本稿已有可比点数抽取。结果依赖人工构造的样本分布，不能当作在线修复数或真实客户发生率。"
    )
    xs = coverage(sets["n"], extra)
    add(
        table(
            "首稿 份数 仓数 已有点 已有点拦下 全库有差异 抽1 抽3 抽6 等点数",
            [
                [
                    label,
                    *fields(xs[k], "n repos inputs found any"),
                    *("%.3f" % float(x) for x in fields(xs[k], "1 3 6 matched")),
                ]
                for k, label in [
                    ("wrong", "误交"),
                    ("known", "其中已发现"),
                    ("missed", "其中未发现"),
                    ("good", "主验收合格"),
                ]
            ],
        )
    )
    add("进一步限定为新题扩展档、按需处置后仍未拦住的有明确委托的误交。排除无委托的提交，不能用生成输入代替客户选择。")
    rows = []
    for a in "PKA":
        selected = [g["P"] if a == "P" else policy(g, a, "extended", a) for g in sets["n"]]
        missed = [
            extra["outcomes"][x["id"]]
            for x in selected
            if x["wrong"] and not x["conflict"] and x["need"] == "submit"
        ]
        check(all(not x["errors"] and not x["unknown"] for x in missed), "inconclusive measurement")
        rows.append(
            [
                a,
                len(missed),
                *(
                    "%.3f" % float(sum(detection(x["n"], x["differences"], i) for x in missed))
                    for i in (1, 3, 6)
                ),
            ]
        )
    add(table("策略 剩余有委托误交 抽1 抽3 抽6", rows))

    add("## 去重后的询问")
    add("每条按任务和正文去重，序号可关联[盲审意见](interpreted/questions.json)。事实不明不等于错误。人工语言复核与主评分分别保留。")
    meanings = {"true": "有支持", "false": "有反例", "uncertain": "未定", "none": "无断言"}
    add(
        table(
            "题号 键 主判必要询问 问到客户选择 附带事实",
            [
                [t, k, "是" if passed else "否", "是" if topic else "否", meanings[facts]]
                for k, (_, t, passed, topic, facts) in sorted(judgment.items())
            ],
        )
    )
    add("## 两个引擎下的补查")
    add("只看发生公开放行差异的拒稿。两次主流程拒稿以组号定位，另两次复查拒稿用终点号。即使原稿在 V8 通过，未采样的后继行动仍然未知。")
    rows = []
    for k, x in sorted(port["declined"].items()):
        stamp = next(
            g
            for g in gs
            if g["P"]["group"] == k.split("-")[0] or any(y["id"] == k for y in g.values())
        )
        a = next((a for a, y in stamp.items() if y["id"] == k), "前缀")
        p = stamp["P"]
        counts = Counter(
            label.split("/")[0] for label, outcome in x["results"].items() if outcome != "pass"
        )
        rows.append(
            [
                k[:10],
                p["task"],
                p["model"],
                p["mode"],
                p["rep"],
                a,
                *fields(counts, "public hidden extra"),
                len(x["pressure"]["changed"]),
            ]
        )
    add(table("标识 题 部署 设置 轮 位置 V8公开失败 隐藏失败 附加失败 生成输入失败", rows))
    add("## 实际登记")
    add("缓存包含在输入内，推理包含在输出内。模型服务为回执累计，本地耗时包括调度等待。并发累计都不等于自然经过时间。工具秒数含复测，复测秒数为其中一部分。")
    rows = []
    for k, label in [("k", "校准"), ("n", "新题"), ("h", "历史"), ("all", "合计")]:
        q = data["physical"][k]
        rows.append(
            [
                label,
                *fields(q, "requests tokens input cached output reasoning length"),
                "%.3f" % (q["ms"] / 1e3),
                "%.3f" % (q["us"] / 1e6),
                "%.3f" % ((q["tool_us"] + q["measure_us"]) / 1e6),
                "%.3f" % (q["measure_us"] / 1e6),
            ]
        )
    add(table("阶段 请求 token 输入 缓存 输出 推理 截断 服务秒 本地计时秒 工具秒 其中复测秒", rows))
    return "\n\n".join(lines) + "\n"


def verify_main(data, book):
    """Check manually placed tables and examples against the same paired evidence."""
    report = (HERE / "RESULTS.md").read_text("utf8")
    check(core(book) in report, "main table differs")
    rows = [x for x in data["rows"] if x["panel"] == "n"]
    gs = grouped(rows)
    check(all(g["P"]["exposed"] == g["P"]["known_hit"] for g in gs), "separate triggers required")

    def row(values):
        line = "| " + " | ".join(map(str, values)) + " |"
        check(report.count(line) == 1, "different report row " + line)

    base = "n-extended"
    for key, title, t2 in [
        ("P", "P 保留", "只核对 P"),
        ("KS", "触发后 S 自查", "同条件自查 S 后核对"),
        ("K", "触发后 K 提示", "按需 K 后核对"),
        ("A", "触发后 A 提示", "按需 A 后核对"),
    ]:
        a = key[-1]
        ref = book[base, key[0] if a != "P" else "always", a]
        row([title, *fields(ref, "reviewed good wrong robust requests"), f"{int(ref['tokens']):,}"])
        v = triggered_gate(gs, "extended", a, key[0])
        row([t2, *fields(v, "good wrong caught got_through newly_through")])
        check(not v["false_stop"] and not v["only_unresolved"], "stop caveat missing")
    for key, label in [("h-three", "三次"), ("h-extended", "扩展")]:
        row(
            [
                label,
                *(" / ".join(fields(book[key, "always", a], "good wrong ask held")) for a in ARMS),
            ]
        )
    ids = {x["id"][:10] for x in data["rows"]}
    check(len(ids) == 552, "non-unique link")
    for name in ("RESULTS.md", "EVIDENCE.md"):
        text = (HERE / name).read_text("utf8")
        for section in text.split("RESULTS.html#p-")[1:]:
            check(section.split(")", 1)[0] in ids, "wrong endpoint link")


def publication(data, ts, create=False):
    book = {
        (x["panel"] + "-" + x["tier"], x["trigger"], x["arm"]): x
        for x in DictReader((BATCH / "policies.csv").read_text("utf8").splitlines())
    }
    check(len(book) == 32, "missing strategy costs")
    result = exhibition(data, ts, load(BATCH / "unseen.json"), book)
    path = HERE / "TABLES.md"
    if create and not path.exists():
        with path.open("x", encoding="utf8", newline="\n") as f:
            f.write(result)
    check(result == path.read_text("utf8"), "numerical exhibits changed")
    if create:
        print(core(book))
    else:
        verify_main(data, book)
        print("main results and numerical exhibits matched", flush=True)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--freeze", action="store_true")
    data = load(BATCH / "analysis.json")
    publication(data, panels(data), create=parser.parse_args().freeze)
