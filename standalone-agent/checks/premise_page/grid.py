"""Link the independent final checks to sealed decisions for the finite-domain viewer."""

from checks.engineering.ledger import check, text_hash
from checks.premise_grid import catalog, ledger, grading
from checks.premises.grading import usage
from checks.premise_review import finite
from decision_agent.model import parse_json
from discovery.record import encode

LABELS = {
    "flags": "选项默认值与说明",
    "helpflag": "帮助选项冲突",
    "hint": "相似命令建议",
    "arghelp": "参数描述",
    "ending": "补丁换行风格",
    "letters": "字符级编辑",
    "lines": "行差异计数",
    "dmp": "转换编辑元组",
    "number": "数字标量",
    "tag": "标签缩写",
    "position": "偏移量与行列",
    "margin": "多行注释缩进",
    "scanner": "扫描与错误计数",
    "trailing": "数组语法诊断",
    "offset": "定位语法节点",
    "pretty": "代码排版",
}


def case(record, grade, scans):
    t = record["trial"]
    examples = catalog.PORTS[t["task"]].inputs
    item = dict(
        id=t["key"],
        pkg=t["package"],
        title=LABELS[t["task"]],
        screen=grade["screened"],
        paid=usage(record["calls"]),
        size=len(catalog.domain(catalog.PORTS[t["task"]].spec)),
    )
    if item["screen"]:
        return item
    base = scans["start"]["readings"]
    index = {encode(p["input"]): i for i, p in enumerate(base)}
    check(len(index) == grade["n"] == item["size"], "missing combinations")

    def locating(results):
        return [index[encode(p["input"])] for p in results["measurements"]]

    arms = {}
    for k, p in record["paths"].items():
        follow = p["steps"].get("follow", {})
        exams = {name: locating(v) for name, v in follow.items()}
        checks = record["review"][k]
        x = {
            "reason": p["reason"],
            "tested": locating(checks),
            "rechecks": exams,
            "witness": None if not checks["proof"] else locating(checks)[checks["index"]],
            "effects": grade["effects"].get(k),
            "choices": {name: grade["arms"][k + "." + name] for name in grading.ENDS},
        }
        if k in scans:
            done = scans[k]
            check(
                all(
                    encode(a["input"]) == encode(b["input"])
                    and encode(a["reference"]) == encode(b["reference"])
                    for a, b in zip(base, done["readings"], strict=True)
                ),
                "incompatible reference",
            )
            x.update(
                after=[s["actual"] for s in done["readings"]],
                condition=done["condition"],
                comparison=done["comparison"]["condition"],
                receipt=done["digest"],
                scan=done["status"],
            )
        arms[k] = x
    item.update(
        arms=arms,
        public=[index[encode(x)] for x in examples],
        base=base,
        condition=scans["start"]["condition"],
        receipt=scans["start"]["digest"],
        scan=scans["start"]["status"],
    )
    return item


def dataset():
    rows = ledger.records()
    outcomes = parse_json(grading.OUTPUT.read_text("utf8"))
    follow = parse_json(finite.REPORT.read_text("utf8"))
    check(
        outcomes["receipts"] == text_hash(ledger.RECEIPTS)
        and follow["input"] == text_hash(grading.OUTPUT),
        "finite evidence binding",
    )
    data = []
    for r in rows:
        k = r["trial"]["key"]
        data.append(case(r, outcomes["details"][k], follow["scans"][k]))
    return {
        "summary": outcomes["summary"],
        "rows": data,
        "audit": follow["audit"]["paths"],
        "total": follow["usage"]["all"],
        "archive": outcomes["receipts"],
    }
