"""Rebuild auditable path and paired tables. No regrading and no online dependencies."""
import csv
from io import StringIO
from discovery.record import load
from .analysis import comparisons
from .design import BATCH, HERE, check


def csv_text(records):
    out = StringIO(newline="")
    writer = csv.DictWriter(out, fieldnames=list(records[0]), lineterminator="\n")
    writer.writeheader()
    for record in records:
        check(record.keys() == records[0].keys(), "inconsistent columns")
        writer.writerow({k: int(v) if isinstance(v, bool) else v for k, v in record.items()})
    return out.getvalue()


def exports(data, comparisons_by_panel):
    # Use one row per logical path. The physical account remains separate.
    fields = """panel repo task origin model rep group arm id effort need op why good ask
    wrong held solved wrong_edit changed first_cap first_output first_reason proposed public_fail
    repaired repaired_good last_length only_reasoning remaining has_opening open_all open_some
    open_error eligible advised retry retry_valid restored real_read signal split points measured
    tool_cells tool_us""".split()
    costs = "requests input cached output reasoning other tokens ms".split()
    rows = sorted(data["rows"], key=lambda t: tuple(t[k] for k in fields[:8]))
    paths = []
    for row in rows:
        values = {k: row.get(k) for k in fields}
        for key in costs:
            usage = row["usage"]
            values[key] = usage[key] if not usage.get(key + "_missing") else None
        paths.append(values)
    pairs = []
    for panel, blocks in comparisons_by_panel.items():
        for label, result in blocks.items():
            for pair in result["pairs"].values():
                for metric, v in pair.items():
                    if not isinstance(v, dict):
                        continue
                    leave_out = list(v["omit"].values())
                    pairs.append(
                        dict(
                            panel=panel,
                            subset=label,
                            base=pair["base"],
                            trial=pair["trial"],
                            metric=metric,
                            n=pair["n"],
                            plus=v["plus"],
                            minus=v["minus"],
                            same=v["same"],
                            net=v["net"],
                            repositories=len(v["repo"]),
                            nonzero=v["nonzero"],
                            omit_min=min(leave_out),
                            omit_max=max(leave_out),
                            sign_flip_p=v["p"],
                        )
                    )
    return {"paths.csv": csv_text(paths), "pairs.csv": csv_text(pairs)}


def check_table(markdown, first, expected):
    # Compare each exact row, including its deployment and strategy labels.
    lines = markdown.splitlines()
    hits = [i for i, s in enumerate(lines) if s.startswith("| " + first + " |")]
    check(len(hits) == 1, "missing or duplicate table " + first)
    found = []
    for s in lines[hits[0] + 2 :]:
        if not s.startswith("|"):
            break
        found.append([p.strip() for p in s.split("|")[1:-1]])
    want = [[f"{p:,}" if type(p) is int else p for p in line] for line in expected]
    check(found == want, "published table drift: " + first)


def verify(data, panels, sensitivity):
    for filename, content in exports(data, panels).items():
        check(content == (BATCH / filename).read_text("utf8"), "changed export " + filename)
    report = (HERE / "RESULTS.md").read_text("utf8")
    budgets = (HERE / "BUDGET.md").read_text("utf8")
    repair = []
    for m, name in [("Q", "Qwen4-Max"), ("D", "DeepSeek v4.1 Flash")]:
        for arm in ("DF", "DR", "LF", "LR"):
            a = panels["a"][m]["arms"][arm]
            xs = [t for t in data["rows"] if t["model"] == m and t["arm"] == arm]
            (mode,) = {t["effort"] for t in xs}
            (limit,) = {t["first_cap"] for t in xs}
            repair.append(
                [
                    name,
                    "默认" if mode == "default" else mode,
                    limit,
                    a["good"],
                    a["wrong"],
                    a["held"],
                    a["last_length"],
                    a["usage"]["requests"],
                    a["usage"]["tokens"],
                ]
            )
    check_table(report, "模型", repair)
    investigation = []
    tools = {"U": "原工具", "E": "明确报错", "S": "结构化参数并报错"}
    for key, description in [("h", "已发生的错误"), ("b", "新题")]:
        for arm in "UE" if key == "h" else "UES":
            a = panels[key]["all"]["arms"][arm]
            investigation.append(
                [
                    description,
                    tools[arm],
                    a["n"],
                    a["real_read"],
                    a["good"],
                    a["ask"],
                    a["wrong"],
                    a["held"],
                    a["usage"]["requests"],
                    a["usage"]["tokens"],
                ]
            )
    check_table(report, "情境", investigation)
    stages = []
    for arm in ("DF", "DR", "LF", "LR"):
        a = panels["a"]["all"]["arms"][arm]
        xs = [t for t in data["rows"] if t["arm"] == arm]
        stages.append(
            [
                arm,
                a["proposed"],
                a["public_fail"],
                a["repaired"],
                a["repaired_good"],
                a["last_length"],
                sum(t["only_reasoning"] and t["last_length"] for t in xs),
                sum(t["repaired"] and t["why"] == "public_failure" for t in xs),
                sum(t["why"] == "unknown_check" for t in xs),
                a["held"],
            ]
        )
        check(sum(stages[-1][i] for i in (5, 7, 8)) == a["held"], "unexplained stop")
    check_table(budgets, "策略", stages)
    delivered = [t for t in sensitivity["distinct_deliveries"] if t["task"].startswith("b")]
    scores = {r["id"]: r for r in load(BATCH / "scores.json")}
    checks = [
        [
            "原公开检查",
            *(
                sum(bool(scores[t["paths"][0]]["public"]) for t in delivered if t["good"] == ok)
                for ok in (False, True)
            ),
        ]
    ]
    for label, field in [
        ("只复测起点已有冲突的点", "still_violates"),
        ("复测全部已观察且获授权的合法点", "violates"),
        ("相同输入下要求任何读者都同意", "any_reader"),
    ]:
        checks.append(
            [label, *(sum(t[field] for t in delivered if t["good"] == ok) for ok in (False, True))]
        )
    check_table(report, "提交前假设核验", checks)
    by_id = {t["id"]: t for t in data["rows"]}
    split = []
    for key, value, label in [
        ("model", "Q", "Qwen"),
        ("model", "D", "DeepSeek"),
        ("rep", 1, "第一轮"),
        ("rep", 2, "第二轮"),
    ]:
        subset = [t for t in delivered if by_id[t["paths"][0]][key] == value]
        errors = [r for r in subset if not r["good"]]
        split.append(
            [
                label,
                len(subset),
                len(errors),
                sum(r["eligible"] for r in errors),
                sum(r["still_violates"] for r in errors),
                sum(r["violates"] for r in errors),
                sum(r["known"] for r in subset),
                sum(r["valid"] for r in subset),
            ]
        )
    check_table((HERE / "ARGUMENTS.md").read_text("utf8"), "去重后分组", split)
    windows = []
    for model, name in [("Q", "Qwen"), ("D", "DeepSeek")]:
        for n in (2, 3):
            sub = [
                v
                for v in delivered
                if by_id[v["paths"][0]]["model"] == model
                and by_id[v["paths"][0]]["usage"]["requests"] == n
            ]
            windows.append(
                [
                    f"{name} {n} 次",
                    len(sub),
                    sum(not t["good"] for t in sub),
                    sum(t["still_violates"] for t in sub),
                    sum(t["violates"] for t in sub),
                    min(by_id[t["paths"][0]]["remaining"] for t in sub),
                ]
            )
    check(sum(w[1] for w in windows) == len(delivered), "unaccounted call limit")
    check_table(budgets, "模型与已用请求", windows)
    ledger = load(BATCH / "recount.json")
    accounting = []
    for key, name in [("k", "校准 K"), ("a", "修复 A"), ("b", "新调查 B"), ("h", "历史 H"), ("all", "总计")]:
        bill = data["physical"][key]
        tool = ledger["physical"] if key == "all" else ledger["panels"][key]["all"]["all"]["cost"]
        accounting.append(
            [
                name,
                *(
                    bill[f]
                    for f in ("requests", "input", "cached", "output", "reasoning", "tokens")
                ),
                f"{bill['ms']/1000:,.3f}",
                f"{tool['tool_us']/1_000_000:,.3f}",
            ]
        )
    check_table((HERE / "REPLAY.md").read_text("utf8"), "组别", accounting)
    print("published tables and exports OK", flush=True)


if __name__ == "__main__":
    data = load(BATCH / "analysis.json")
    tables = comparisons(data["rows"])
    for filename, content in exports(data, tables).items():
        (BATCH / filename).write_text(content, encoding="utf8", newline="\n")
    verify(data, tables, load(BATCH / "sensitivity.json"))
