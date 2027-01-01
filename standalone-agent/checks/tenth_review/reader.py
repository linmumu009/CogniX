"""Build a static, offline viewer from audited results. No HTML from a proposal is executed."""
from __future__ import annotations
from difflib import unified_diff
import json
from checks.engineering.ledger import check
from checks.tenth.sources import catalog, tree, ROOT
from checks.tenth.tickets import steps
from discovery.record import digest
from engineering.workspace import patch
from .second_edit import FROZEN, seed
from .account import HERE, records, account
from .grading import grade, key
from .paired import entry, NAMES

OUTPUT = ROOT / "INTEGRATED.html"
TITLES = {
    "bea6028": "递增多段预发布标识",
    "9c8692a": "波浪号范围的预发布下界",
    "a7ab13a": "从字符串提取完整版本",
    "5f3ca13": "预发布版本范围的包含关系",
    "bec0354": "保留传入的分箱阈值",
    "cdd37e4": "退化数据的三种阈值",
    "2e7ffcc": "分位数与快速选择的非法输入",
    "4e126a7": "支持非对称比较器",
    "73413b9": "去尾零时保留指数",
    "6522f86": "本地化非数字占位符",
    "932d0c1": "零的精度与单位前缀",
    "228409f": "保留显式的负零符号",
    "5c8f6e6": "首次抛错后的行为反转",
    "e31ee01": "比较集合中的重复成员",
    "f64d990": "交换操作的越界判断",
    "f6fd605": "深复制可枚举的符号属性",
}


def diff(old, new):
    return "".join(
        unified_diff(
            old.splitlines(True), new.splitlines(True), fromfile="before", tofile="after", n=3
        )
    )


def failure_trials():
    result = json.loads((HERE / "second_review.json").read_bytes())
    later = json.loads((HERE / "boundary_results.json").read_bytes())
    direct = json.loads((HERE / "callers.json").read_bytes())
    parents = {r["trial"]["key"]: r for r in records()}
    grades = json.loads((HERE / "second_grades.json").read_bytes())
    for row in json.loads(FROZEN.read_bytes()):
        t = row["trial"]
        x = result["items"][t["key"]]
        s = row["stages"][0]
        start, plan, _ = seed(t, parents[t["origin"]])
        failed = patch(start, plan["edits"])
        final = tree(t["h"]) | row["delta"]
        x["later"] = audit_case(later, x["copy"]) if x["public"] else None
        x["caller"] = caller_case(direct, x["copy"]) if x["public"] else None
        x["changes"] = {n: diff(failed[n], v) for n, v in final.items() if failed[n] != v}
        x["attempts"] = [
            [a["plan"].get("op", "?"), a["status"], model]
            for a, model in zip(s["actions"][2:], s["model_actions"][2:], strict=True)
        ]
        event = s["tests"][0]
        x["failure"] = (
            event.get("syntax") or str(sum(not v["ok"] for v in event["mandatory"])) + " 项公开验收失败"
        )
        g = grades[x["copy"]]
        x["misses"] = sorted(set(g["quickjs"]["bad"]) | set(g["v8"]["bad"]))
    return result


def caller_case(cases, sig):
    group = cases.get(sig[:7])
    if not group:
        return None
    r = group["reports"][sig]
    if not r["licensed"]["confirmed"]:
        return None
    return dict(
        different=[
            dict(input=group["inputs"][i], reference=group["original"][i], candidate=r["actual"][i])
            for i in r["licensed"]["confirmed"]
        ],
        fixed=len(r["fixed"]["confirmed"]),
        adaptive=len(r["contrast"]["confirmed"]),
    )


def audit_case(later, sig):
    if sig not in later["copies"]:
        return None
    v = later["copies"][sig]
    ref = later["references"][sig[:7]]
    return dict(
        different=[
            dict(input=ref["inputs"][i], reference=ref["labels"][i], candidate=v["actual"][str(i)])
            for i in v["different"]
        ],
        unconfirmed=len(v["unconfirmed"]),
    )


def payload():
    info = account()
    tasks = {}
    for h, title in TITLES.items():
        meta = catalog()[0][h]
        steps_for_h = steps(h)
        tasks[h] = dict(
            title=title,
            source=meta["remote"],
            files=len(tree(h)),
            fix=meta["fix"],
            requests=[t.describe() for t in steps_for_h],
            date=meta["date"],
        )
    coverage = json.loads((HERE / "coverage.json").read_bytes())["copies"]
    later = json.loads((HERE / "boundary_results.json").read_bytes())
    direct = json.loads((HERE / "callers.json").read_bytes())
    reading = json.loads((HERE / "reading.json").read_bytes())["rows"]
    settle = json.loads((HERE / "handoff.json").read_bytes())
    exits = {v["key"]: v for v in settle["events"]}
    switches = json.loads((HERE / "mechanisms.json").read_bytes())["effects"]
    enabled = {
        (k, v["block"]): v["activated"] for k, data in switches.items() for v in data["details"]
    }
    changes = {}
    traces = []
    for row in records():
        item = entry(row)
        h = item["h"]
        baseline = tree(h)
        item["opportunity"] = enabled.get((item["arm"], item["block"]))
        item["location"] = reading[item["key"]]
        item["exit"] = exits.get(item["key"])
        item["tail"] = settle["tails"].get(item["key"])
        item["versions"] = []
        item["delta"] = {}
        item["grade"] = grade(row)
        sig = key(h, baseline | row["delta"])
        item["coverage"] = coverage.get(sig)
        item["later"] = audit_case(later, sig) if item["delivered"] else None
        item["witness"] = later["controls"].get(item["key"])
        item["caller"] = caller_case(direct, sig) if item["delivered"] else None
        for n, s in row["delta"].items():
            sid = digest([h, n, s])
            item["delta"][n] = sid
            if sid not in changes:
                changes[sid] = diff(baseline[n], s)
        for s in row["stages"]:
            ops = []
            calls = {c["at"]: c for c in s["calls"]}
            for i, a in enumerate(s["actions"]):
                c = calls.pop(i, None)
                p = a["plan"]
                op = p.get("op", "?")
                if "edits" in p and isinstance(p["edits"], list):
                    p = {
                        "op": op,
                        "lines": [
                            dict(file=e.get("file"), start=e.get("from"), end=e.get("to"))
                            for e in p["edits"]
                            if isinstance(e, dict)
                        ],
                    }
                ops.append(
                    dict(
                        plan=p,
                        status=a["status"],
                        version=a["version"][:12],
                        tokens=c["reply"].get("total_tokens") if c else 0,
                        shared=bool(c and c["shared"]),
                        payer=c["ref"] if c else "",
                        local=c is None,
                    )
                )
            for c in calls.values():
                ops.append(
                    dict(
                        plan={},
                        status=s["error"] or "end",
                        version="",
                        tokens=c["reply"].get("total_tokens"),
                        shared=c["shared"],
                        payer=c["ref"],
                        local=False,
                    )
                )
            checks = []
            for test in s["tests"]:
                checks.append(
                    dict(
                        mode=test["mode"],
                        passed=sum(a["ok"] for a in test["mandatory"]),
                        public=len(test["mandatory"]),
                        probes=len(test["probes"]),
                        diff=sum(p["different"] for p in test["probes"]),
                        confirmed=sum(q["confirmed"] for q in test["confirmation"]),
                        selected=[
                            dict(input=p["input"], verdict=p["verdict"], origin=p["origin"])
                            for p in test["probes"]
                        ],
                    )
                )
            item["versions"].append(
                dict(
                    ops=ops,
                    checks=checks,
                    error=s["error"],
                    ready=s["ready"],
                    authority=s["authority"][:12],
                    version=s["version"][:12],
                )
            )
        item["writes"] = row["io"]
        traces.append(item)
    check(
        len(traces) == len(NAMES) * 40 and set(r["h"] for r in traces) == set(tasks),
        "viewer incomplete",
    )
    return dict(
        info=info,
        rows=traces,
        tasks=tasks,
        changes=changes,
        arms=list(NAMES),
        second=failure_trials(),
    )


def render(path=OUTPUT, create=False):
    data = (
        json.dumps(payload(), ensure_ascii=True, separators=(",", ":"))
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("&", "\\u0026")
    )
    view = (
        (HERE / "reader.html")
        .read_text("utf8")
        .replace("/* PROGRAM */", (HERE / "reader.js").read_text("utf8"))
        .replace("/* ARCHIVE */", data)
    )
    if create:
        with path.open("x", encoding="utf8", newline="\n") as f:
            f.write(view)
    else:
        check(path.read_text("utf8") == view, "outdated viewer")
    print("interactive casebook", len(view.encode()), "bytes")
