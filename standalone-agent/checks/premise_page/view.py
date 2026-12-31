"""Publish only the fields used in the offline viewer. No provider settings or executable source."""

from __future__ import annotations

import json
from pathlib import Path

from checks.engineering.ledger import check, text_hash
from checks.premises import ledger, grading, tasks, campaign, downstream
from checks.premise_review.evidence import editions
from checks.premise_review import coverage
from checks.premise_review import attribution, history, rotation, tally, feedback, fold, interaction
from checks.premise_paths import grading as matched
from decision_agent.model import parse_json
from discovery.record import digest
from . import grid

HERE = Path(__file__).resolve().parent
HTML = tasks.HOME / "PREMISES.html"
TITLES = {
    "group": "帮助分组顺序",
    "origin": "正负选项归属",
    "term": "子命令显示",
    "xml": "编辑记录转 XML",
    "radius": "补丁搜索顺序",
    "headers": "反转补丁文件头",
    "attach": "注释衔接",
    "anchor": "锚点分配",
    "reviver": "删除数组条目",
    "cursor": "光标所属节点",
    "insert": "插入及替换",
    "lookup": "读取嵌套设置",
    "wrap": "帮助文本换行",
    "split": "保留换行的分词",
    "fold": "流式折行",
    "strip": "删除注释",
}


def read(path):
    return parse_json(path.read_text("utf8"))


def probes(result):
    out = []
    for item, r in zip(result["selected"], result["measurements"], strict=True):
        point = {k: item[k] for k in ("input", "control", "edits", "split", "origin", "lines")}
        point.update(state=r["state"], expected=r["reference"], actual=r["actual"])
        if "anchor" in item:
            point["line"] = item["anchor"]
        out.append(point)
    return {
        "index": result["index"],
        "asked": result["consulted"],
        "tests": out,
        "proof": result["proof"]["certificate"] if result["proof"] else None,
    }


def initial(data):
    if data["paths"]:
        return None
    first = data["initial"]
    if "public" in first:
        return "验收未通过"
    return "输出截断" if first["draft"] == "length" else "未取得可用初稿"


def later(r, grade):
    """First missed holdout beyond any tested input in this block."""
    task = r["trial"]["task"]
    codes = editions(r)
    bench = campaign.bench_for(task)
    out = {}
    for version, assessment in grade["versions"].items():
        if not assessment["independent"]:
            continue
        i = assessment["independent"][0]
        point = downstream.inputs(task)[i]
        cell = bench.read(codes[version], [point], "example")[0]
        check(cell["state"] != "same" and i not in grade["overlap"], "different follow-up example")
        out[version] = {**cell, "n": i + 1}
    return out


def item(r, grade, effect, scatter):
    t = r["trial"]
    key = t["key"]
    entry = {
        "id": key,
        "origin": t["origin"],
        "task": t["task"],
        "pkg": t["package"],
        "title": TITLES[t["task"]],
        "screen": initial(r),
        "physical": grading.usage(r["calls"]),
    }
    if entry["screen"]:
        return entry
    paths = grade["paths"]
    for k in ("fixed", "joint"):
        path = r["paths"][k]
        path_data = paths[k]
        path_data["first"] = probes(r["review"][k])
        path_data["reason"] = path["reason"]
        path_data["after"] = (
            probes(path["steps"]["follow"][k]) if "follow" in path["steps"] else None
        )
        path_data["prior"] = (
            path["steps"].get("follow", {}).get(k, {}).get("prior", {}).get("state")
        )
    entry.update(
        later=later(r, grade),
        checks=paths,
        public=tasks.get(t["task"]).calls,
        grades={k: len(v["failures"]) for k, v in grade["versions"].items()},
        skipped=len(grade["overlap"]),
        audit=effect["deliveries"],
        rotation=scatter["times"],
    )
    return entry


def expanded():
    data = read(coverage.FILE)
    check(data["archive"] == text_hash(matched.REPORT), "different B grade")
    stats = data["summary"]
    originals = {r["trial"]["key"]: r["trial"]["origin"] for r in ledger.records()}
    matched_normal = set()
    matches = 0
    for task in data["results"].values():
        rows = task["versions"]
        clean = {arm["start"] for key, arm in rows.items() if originals[key] == "paired-a"}
        for paths in rows.values():
            for name, rid in paths.items():
                if name != "start" and rid in clean:
                    matched_normal.add(rid)
                    matches += 1
    return dict(
        counts=stats["counts"],
        restored=len(matched_normal),
        same_bytes=matches,
        changed=stats["changed"],
        totals=stats["totals"],
    )


def extra():
    """Never use new evidence to rewrite an original decision."""
    chars = read(feedback.FILE)
    shapes = read(fold.FILE)
    paired = read(interaction.FILE)
    check(
        chars["archive"] == shapes["archive"] == paired["archive"] == text_hash(ledger.RECEIPTS),
        "wrong initial archive",
    )
    check(chars["scores"] == paired["scores"] == text_hash(grading.REPORT), "wrong scoring table")
    updates = chars["summary"]["changed"]
    check(
        updates == paired["summary"]["changed"] and set(updates) == {"public", "fixed", "joint"},
        "different misses",
    )
    (affected,) = updates["joint"]
    task = next(x for x, r in chars["results"].items() if affected in r["programs"])
    table = chars["results"][task]
    code = table["programs"][affected]["start"]
    sample = table["studies"]["novel"]["results"][code]
    tests = paired["results"][task]["tables"]
    check(shapes["proof"]["revision"] == sample["proof"]["revision"] == code, "wrong example")
    edits = tests["both"]["paths"][affected]["constant"]
    check(edits["witness"]["trace"]["previous"] == code, "wrong first version")
    return dict(
        id=affected,
        coverage=expanded(),
        changed=updates,
        revised=chars["summary"]["revised"],
        grid=shapes["summary"]["groups"]["grid"],
        four=shapes["summary"]["examples"][:4],
        probe=sample["proof"]["repeat"],
        ranks=sample["ranks"],
        sizes={k: v["size"] for k, v in tests.items()},
        failures=len(sample["errors"]),
        change=edits["changes"],
        discovery=edits["introduced"],
        witness=edits["witness"]["trace"],
    )


def dataset():
    records = ledger.records()
    grades = read(grading.REPORT)
    primary = read(grading.SUMMARY)
    review = read(attribution.FILE)
    spins = read(rotation.ROTATIONS)
    check(digest(grading.summarize(records, grades)) == digest(primary), "different summary")
    check(
        spins["outcomes"] == review["scores"] == text_hash(grading.REPORT),
        "different outcome table",
    )
    check(spins["matrix"] == review["matrix"], "different audit set")
    rows = []
    for r in records:
        key = r["trial"]["key"]
        rows.append(item(r, grades[key], review["detail"].get(key), spins["trials"].get(key)))
    history_data = read(history.REPORT)
    other = read(matched.REPORT)
    check(other["first"] == text_hash(grading.REPORT), "mismatched secondary cohort")
    return {
        "extra": extra(),
        "grid": grid.dataset(),
        "matches": tally.rebuild(records, other["detail"], other["groups"], supplement=True),
        "bills": other["combined"],
        "rows": rows,
        "usage": primary["physical"]["all"],
        "seeds": spins["seeds"],
        "history": {k: v["selected"]["local"][0] for k, v in history_data.items()},
        "archive": primary["archive"],
    }


def render(data):
    doc = (HERE / "page.html").read_text("utf8")
    raw = json.dumps(
        data, allow_nan=False, sort_keys=True, ensure_ascii=False, separators=(",", ":")
    )
    for v in ("<", ">", "&", "\u2028", "\u2029"):
        raw = raw.replace(v, "\\u%04x" % ord(v))
    for tag, s in [
        ("@@STYLE@@", (HERE / "reader.css").read_text("utf8")),
        ("@@SCRIPT@@", (HERE / "reader.js").read_text("utf8")),
        ("@@DATA@@", raw),
    ]:
        check(doc.count(tag) == 1, "bad HTML placeholder")
        doc = doc.replace(tag, s)
    return doc


def publish(create=False):
    data = dataset()
    html = render(data)
    if create:
        with HTML.open("x", encoding="utf8", newline="\n") as f:
            f.write(html)
    check(HTML.read_text("utf8") == html, "different evidence viewer")
    print(HTML.name, len(data["rows"]), digest(data), text_hash(HTML))


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    publish(p.parse_args().create)
