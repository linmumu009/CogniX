"""A self-contained reader. Code and observations are inert text, including in file URLs."""

from __future__ import annotations

import argparse
import base64
import difflib
from hashlib import sha256
import json

from checks.engineering.ledger import check, text_hash
from checks.responsibility import ledger
from checks.responsibility.corpus import get, ALL
from checks.responsibility.sources import project
from discovery.record import digest
from engineering.bridge import safe
from engineering.runner import Data
from engineering.workspace import revision
from responsibility.agent import ARMS
from responsibility.lab import Files
from .source import HERE
from .independent import reconstruct
from . import publish, portability, mutations, intent

PAGE = HERE.parents[1] / "RESPONSIBILITY.html"
NAMES = {
    "owners": "附件与草稿",
    "choice": "选项与自由回答",
    "marks": "白板笔宽",
    "zoom": "界面字号",
    "history": "历史浏览",
    "completion": "补全与输入",
    "notes": "批注重定位",
    "windows": "跨窗口合并",
    "lines": "行列坐标",
    "reviver": "遍历回调",
    "comments": "注释换行",
    "number": "数值格式",
    "argument": "参数选项",
    "similar": "候选建议",
    "reverse": "逆向补丁",
    "endings": "行尾转换",
    "queue": "消息队列",
    "step": "交接竞态",
    "rounds": "学习轮次",
}


def difference(a: Files, b: Files) -> str:
    return "\n".join(
        line
        for f, src in a.items()
        for line in difflib.unified_diff(
            src.splitlines(), b[f].splitlines(), "原始 / " + f, "变更 / " + f, n=3, lineterm=""
        )
    )


def task(k: str) -> Data:
    t = get(k)
    return {
        "project": project(k),
        "title": NAMES[k],
        "request": t.request,
        "context": t.change(t.base).context,
        "base": t.base,
        "public": t.public,
        "fixed": t.fixed,
        "hidden": t.hidden,
        "extra": portability.additions(k) if k in mutations.EDITS else {},
    }


def change(out: Data, files: Files, target: Files) -> str:
    value = difference(files, target)
    key = digest(value)
    if value:
        out[key] = value
        return key
    return ""


def history(row: Data, x: Data | None, patches: Data) -> Data:
    code = reconstruct(row)
    t = row["trial"]
    request = get(t["name"])
    result = {
        **t,
        "calls": [
            {
                "purpose": c["purpose"],
                "arm": c["arm"],
                "us": c["us"],
                "status": c["reply"].get("error", "ok" if "plan" in c["reply"] else "end"),
                "tokens": c["reply"].get("total_tokens"),
            }
            for c in row["calls"]
        ],
    }
    if x is None:
        return {
            **result,
            "rejected": row["not_admitted"],
            "screening": row.get("screening", {}),
            "initial": row.get("candidate", ""),
            "diff": change(patches, request.base, code["candidate"]) if "candidate" in code else "",
        }

    result.update(
        initial=row["initial"],
        diff=change(patches, request.base, code["initial"]),
        strict=x["strict"],
        binding=row["binding"],
        opposite=x["grade"]["opposite"],
    )
    arms = {}
    for a in ARMS:
        r = row["arms"][a]
        score = x["scores"]["formal"][a]
        check(revision(code[a]) == r["final"], "incorrect final change")
        arms[a] = {
            "action": r["outcome"],
            "alert": r["alert"],
            "revision": r["final"],
            "diff": change(patches, code["initial"], code[a]),
            "fail": {name: sorted(tests) for name, tests in x["checks"][a].items()},
            "attempts": r["attempts"],
            "trace": r.get("localization"),
            **{
                k: score[k]
                for k in ("requests", "total_tokens", "unknown", "elapsed_us", "checks", "cells")
            },
        }
    result.update(arms=arms, rounds=row["arms"]["discover"]["investigations"])
    return result


def transfer(supplied: Data) -> list[Data]:
    cases = []
    panel = publish.read(portability.PANEL)
    for x in panel["copies"]:
        if not x["issue"]:
            continue
        res = []
        for bank in supplied["portable"]["banks"]:
            for v in bank["outcomes"]:
                if v["revision"] == x["revision"]:
                    res.append({"key": bank["key"], "hits": v["hits"], "wave": bank["wave"]})
        check(len(res) == 3, "incomplete reuse record")
        e = next(e for e in mutations.EDITS[x["task"]] if e.name == x["issue"])
        cases.append(
            {
                "name": x["task"],
                "issue": e.name,
                "before": e.before,
                "after": e.after,
                "fixed": list(x["fixed"]),
                "prior": x["old"],
                "hidden": list(x["hidden"]),
                "waves": sorted(res, key=lambda r: r["wave"]),
            }
        )
    return cases


def model(rows: list[Data], data: list[Data], supplied: Data, metrics: Data, stamp: str) -> Data:
    indexed = {x["key"]: x for x in data}
    text = {}
    trials = [history(r, indexed.get(r["trial"]["key"]), text) for r in rows]
    info = ledger.HERE / "THIRD-PARTY-NOTICES.txt"
    controls = publish.read(intent.CONTROL)
    return {
        "receipt": stamp,
        "tasks": {k: task(k) for k in ALL},
        "notices": info.read_text("utf8"),
        "trials": trials,
        "patches": text,
        "future": transfer(supplied),
        "gate": metrics["gate"],
        "intent": {
            k: {
                "readings": c,
                "body": ("" if k == "completion" else mutations.SETUP[k] + "\n") + intent.CLAIMS[k],
            }
            for k, c in controls.items()
        },
        "account": metrics["account"],
        "summaries": {k: v["scores"] for k, v in metrics["panels"].items()},
        "local": {k: v["local"] for k, v in metrics["panels"].items()},
    }


def literal(data: Data) -> str:
    # No interpolation of model text into script, style, attributes or HTML.
    return (
        json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        .replace("&", r"\u0026")
        .replace("<", r"\u003c")
        .replace(">", r"\u003e")
    )


def render(info: Data) -> str:
    check(safe(info), "unsafe string in display payload")

    def src(name):
        return (HERE / name).read_text("utf8")

    js = src("reader.js")
    security = base64.b64encode(sha256(js.encode("utf8")).digest()).decode("ascii")
    html = src("reader.html")
    for marker, value in (
        ("DIGEST", security),
        ("CSS", src("reader.css")),
        ("JAVASCRIPT", js),
        ("DATA", literal(info)),
    ):
        name = "{{" + marker + "}}"
        check(html.count(name) == 1, "bad template " + name)
        html = html.replace(name, value)
    return html


def build() -> str:
    rows, data, supplied = publish.inputs()
    metrics = publish.read(publish.SUMMARY)
    check(
        digest(publish.measurements(rows, data, supplied))
        == digest({k: v for k, v in metrics.items() if k not in ("files", "tables")}),
        "stale scorecard",
    )
    return render(model(rows, data, supplied, metrics, text_hash(ledger.RECEIPTS)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--create", action="store_true")
    flags = parser.parse_args()
    publish.publish_text(PAGE, build(), flags.create)
    print(PAGE.name, text_hash(PAGE))
