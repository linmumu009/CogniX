"""Read only sealed numbers and note lengths. Do not import or execute any candidate."""
import json
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / "crossover" / "batch"


def read(name):
    return json.loads((ROOT / (name + ".json")).read_bytes())


def keyed(rows):
    result = {r["id"]: r for r in rows}
    assert len(result) == len(rows)
    return result


def load():
    seal, log = read("seal"), read("records")
    rows, schedule = keyed(read("scored")), keyed(seal["rows"])
    calls, port, extra = (
        keyed(log["records"]),
        keyed(read("portability")),
        keyed(read("compatible-extra")),
    )
    assert rows.keys() == schedule.keys() == calls.keys() == port.keys()
    assert extra.keys() == {i for i, r in rows.items() if r["edited"]}
    cells = {}
    for i, r in rows.items():
        assert all(r[k] == v for k, v in schedule[i].items())
        p, steps = port[i], calls[i]["calls"]
        assert p["original"]["ok"] == r["ok"] and p["version"] == r["version"]
        r["compat"] = p["compatible"]["ok"]
        if i in extra:
            e = extra[i]
            assert (e["version"], e["original"], e["compatible"]) == (
                r["version"],
                r["ok"],
                r["compat"],
            )
            assert e["combined"] == r["compat"]
        assert len(steps) == r["calls"] and not r["deferred"]
        assert all(sum(c["reply"][k] for c in steps) == r[k] for k in ("tokens", "output"))
        r["stop"] = r["arm"] in "BDE" and len(steps) == 1
        if r["stop"]:
            assert not (r["edited"] or r["ok"] or r["compat"])
            reply = steps[0]["reply"]
            if r["error"] == "note_length":
                assert len(reply["data"]["note"]) > 900
            else:
                assert r["error"] == reply["error"] == "length" and reply["output"] == 2048
        else:
            assert len(steps) == 1 + (r["arm"] in "BDE")
        cells[r["model"], r["task"], r["rep"], r["arm"]] = r
    assert len(cells) == len(rows)
    assert sum(r["calls"] for r in rows.values()) == log["debited"]
    assert log["debited"] + sum(r["stop"] for r in rows.values()) == seal["cap"]
    print("实际请求 / 原上限", log["debited"], seal["cap"])
    print(
        "阶段与结果",
        dict(
            Counter(
                ("准备" if r["stop"] else "交付", r["error"] or "ok", r["compat"])
                for r in rows.values()
            )
        ),
    )
    print("校准", dict(Counter((r["model"], r["ok"]) for r in rows.values() if r["arm"] == "K")))
    return cells


def total(rows, key):
    return sum(r[key] for r in rows)


def compare(tag, pairs):
    # Same model, task and repetition. The right side is an observed comparator only.
    left, right = zip(*pairs)
    f = [(x, y) for x, y in pairs if x["stop"]]
    n = len(f)
    print(
        tag,
        len(pairs),
        "准备失败",
        n,
        "请求",
        total(left, "calls"),
        total(right, "calls"),
        "总token",
        total(left, "tokens"),
        total(right, "tokens"),
    )
    for key in ("ok", "compat"):
        a, b = total(left, key), total(right, key)
        print(
            " ",
            key,
            f"左[{a},{a+n}] 右{b} 净差[{a-b},{a+n-b}]",
            "左停时右过",
            sum(y[key] for _, y in f),
            "左每件请求乐观下界",
            round((total(left, "calls") + n) / (a + n), 3),
        )


def main():
    cells = load()
    prepared = [
        (x, cells[m, t, j, "C" if a == "D" else "A"])
        for (m, t, j, a), x in cells.items()
        if a in "BDE"
    ]
    main_pairs = [(x, y) for x, y in prepared if x["arm"] in "BD"]
    for arm in ("B", "D", "BD", "E"):
        compare(arm, [(x, y) for x, y in prepared if x["arm"] in arm])
    for model in sorted({x["model"] for x, _ in prepared}):
        compare(model, [(x, y) for x, y in main_pairs if x["model"] == model])
    for arms in ("BE", "VA", "OV"):
        ab = [
            (cells[m, t, j, arms[0]], cells[m, t, j, arms[1]])
            for m, t, j, a in cells
            if a == arms[0] and (m, t, j, arms[1]) in cells
        ]
        print(
            arms,
            "共同样本",
            len(ab),
            "原/兼容/可回退/请求",
            [
                tuple(total(group, k) for k in ("ok", "compat", "stop", "calls"))
                for group in zip(*ab)
            ],
        )
    for arm in ("BD", "E"):
        group = [(x, y) for x, y in prepared if x["arm"] in arm]
        f = [(x, y) for x, y in group if x["stop"]]
        print(
            arm,
            "停因",
            dict(Counter(x["error"] for x, _ in f)),
            "已耗输出",
            sum(x["output"] for x, _ in f),
            "同轮直交输出",
            sum(y["output"] for _, y in f),
            "拼接超6144",
            sum(x["output"] + y["output"] > 6144 for x, y in f),
        )
        over = [x for x, _ in group if x["output"] > 6144]
        print("  原路径超6144数/原过/兼容过", len(over), total(over, "ok"), total(over, "compat"))
    for t in sorted({x["task"] for x, _ in main_pairs}):
        kept = [(x, y) for x, y in main_pairs if x["task"] != t]
        print(
            "删",
            t,
            "净差乐观上界 原/兼容",
            [sum(x[k] + x["stop"] - y[k] for x, y in kept) for k in ("ok", "compat")],
        )


if __name__ == "__main__":
    main()
