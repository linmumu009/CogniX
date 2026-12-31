"""Build a self-contained reader from already validated ledgers. No JS from model answers."""
from __future__ import annotations
import argparse
import json
from checks.authority import clients, campaign
from checks.duty import summary, tickets, source
from checks.engineering.ledger import check, text_hash
from decision_agent.model import parse_json
from discovery.record import digest
from . import roles, impact, reality

HERE = reality.caller.HERE
HTML = HERE.parents[1] / "ADJUDICATION.html"
NAMES = {
    "decimal": "小数尾数",
    "literal": "布尔值匹配",
    "clock": "时间戳",
    "float": "特殊浮点数",
    "style": "大小写",
    "pair": "空值换行",
    "document": "文档注释",
    "scalar": "空标量",
    "address": "地址端口",
    "heading": "帮助分组",
    "label": "选项描述",
    "setter": "取值来源",
    "storage": "存储模式",
    "compare": "比较器实参",
    "callback": "异步返回值",
    "eof": "末行换行",
}
ALIAS = {"yaml": "yaml", "commander": "Commander", "diff": "jsdiff"}
NATIVE = {
    "before": "旧版整体写入",
    "route": "启动配置",
    "extension": "扩展修改",
    "port": "通用移植",
    "marker": "去除字节序标记",
    "annotation": "去除注释",
    "touch": "重复写入",
    "space": "末尾增加空行",
    "serialize": "整体序列化",
    "branch": "仅保留变更分支",
    "foreign": "移除注释与标记",
    "mixed": "重复时去掉标记",
    "compact": "重复时压缩",
    "canonical": "重复时重打印",
    "clean": "制表符缩进",
}


def subset(x, *fields):
    return {k: x[k] for k in fields if k in x}


def main_row(r, g):
    t = r["trial"]
    k = t["name"]
    ticket = tickets.get(k)
    result = {
        "id": t["key"],
        "name": NAMES[k],
        "source": t["start"],
        "group": t["panel"],
        "task": ticket.mandate.task,
        "pkg": ALIAS[t["package"]],
        "sha": source.CASES[k][1],
        "cost": summary.price(r["calls"]),
    }
    if not r["arms"]:
        return {**result, "excluded": r["excluded"]}
    original = r["start"]
    versions = g["versions"]
    actions = {}
    for a, arm in r["arms"].items():
        d = r["decisions"][a.removesuffix("_guided")]
        o = summary.outcome(r, g, a, "clean")
        act = {
            **subset(
                o,
                "good",
                "hold",
                "false_veto",
                "lost",
                "veto",
                "cells",
                "tokens",
                "requests",
                "released_bad",
                "gained",
                "retested",
                "unknown",
            ),
            **subset(arm, "outcome", "reason"),
            **subset(d, "stop", "inputs", "residual"),
            "gaps": len(d["gaps"]),
        }
        if arm["delivered"]:
            act["delivered"] = arm["delivered"][:12]
            assessed = versions[arm["delivered"]]
            domain = assessed["domain"]
            act["grid"] = {
                "n": len(ticket.mandate.cells),
                "contradictions": len(domain["contradictions"]),
                "missing": len(domain["unreadable"]),
                "upstream": "upstream" not in assessed["fail"],
                "held": sum(k in assessed["fail"] for k in ("stable1", "stable2")),
            }
        if d["proofs"]:
            proof = d["proofs"][0]
            act["witness"] = {
                "input": dict(
                    zip(
                        [z[0] for z in parse_json(ticket.mandate.axes)],
                        proof["arguments"],
                        strict=True,
                    )
                ),
                **subset(proof, "actual", "required", "field"),
            }
        if d["veto"]:
            reply = next(x["reply"] for x in r["calls"] if x["purpose"] == arm["requests"][-1])
            if "error" in reply:
                act["repair_error"] = reply["error"]
        actions[a] = act
    direct = r["decisions"]["direct"]
    return {
        **result,
        "version": original[:12],
        "old": versions[original]["clean"],
        "vote": direct.get("vote", "unavailable"),
        "forecast_error": next(
            c["reply"].get("error") for c in r["calls"] if c["purpose"] == "forecast"
        ),
        "claims": direct["claims"],
        "acts": actions,
    }


def client_row(row, g, tests, extra):
    t = row["trial"]
    result = {
        "id": t["key"],
        "name": NATIVE[t["name"]],
        "source": t["cohort"],
        "cost": summary.price(row["calls"]),
    }
    if not row["roles"]:
        return {**result, "excluded": row["excluded"]}
    initial = row["attempts"]["start"]
    info = g["assessment"]
    groups = []
    for i, items in enumerate(row["roles"]):
        sample = {}
        for path, r in items.items():
            sample[path] = {
                **subset(r, "status", "veto", "spent", "outcome", "trace"),
                "left": r["possible"].bit_count(),
                "ok": bool(r["outcome"] and info[r["outcome"]]["pass"][i]),
            }
        groups.append(sample)
    actual = {}
    for customer, x in tests.items():
        actual[customer] = {
            "fail": x["initial"]["fail"],
            "gaps": len(x["initial"]["gaps"]),
            "repair_gaps": len(x["repair"]["gaps"]) if x["repair"] else None,
            "shadow": x["held"]["start"],
            "actions": {
                a: subset(
                    t,
                    "decision",
                    "veto",
                    "good",
                    "bad",
                    "hold",
                    "tokens",
                    "requests",
                    "false_veto",
                    "no_offer",
                )
                for a, t in x["actions"].items()
            },
        }
    return {
        **result,
        "version": initial["revision"][:12],
        "repair": next(
            (
                subset(c["reply"], "total_tokens", "error")
                for c in row["calls"]
                if c["purpose"] == "repair"
            ),
            None,
        ),
        "fields": campaign.fields(initial["review"]),
        "roles": groups,
        "actual": actual,
        "changes": extra["changed"].get("3", []),
    }


def dataset():
    a, base = impact.data()
    b, clients_table = roles.data()
    runtime = parse_json(reality.FILE.read_text("utf8"))
    extra = parse_json(roles.FILE.read_text("utf8"))
    impact_table = parse_json(impact.FILE.read_text("utf8"))
    check(
        text_hash(reality.ledger.RECEIPTS) == runtime["records"]
        and text_hash(impact.grading.GRADES) == impact_table["grades"]
        and text_hash(roles.evaluation.GRADES) == extra["grades"],
        "rebuild audits first",
    )
    sub = extra["all"]
    return {
        "samples": [main_row(*x) for x in a],
        "scopes": [
            client_row(
                r,
                g,
                runtime["receipts"][r["trial"]["key"]],
                extra["by_start"].get(r["trial"]["key"]),
            )
            for r, g in b
        ],
        "profiles": clients.PROFILES,
        "main": {p: base[p]["clean"]["arms"] for p in summary.PANELS},
        "scores": sub["counts"],
        "renew": sub["renew"],
        "roles_vary": sub["varies"],
        "actual": {k: v["all"] for k, v in runtime["results"].items()},
        "gate": impact.entrance(base),
        "primary": base["physical"]["total"],
        "transfer": clients_table["physical"],
        "errors": [base["physical"]["total"]["errors"], clients_table["errors"]],
    }


def render(data):
    payload = json.dumps(
        data, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False
    )
    # All model-originated values remain inert, even if a proposal contains an HTML end tag.
    for token in ("<", ">", "&", "\u2028", "\u2029"):
        payload = payload.replace(token, f"\\u{ord(token):04x}")
    html = (HERE / "viewer.html").read_text("utf8")
    for name, content in (
        ("STYLE", (HERE / "reader.css").read_text("utf8")),
        ("CODE", (HERE / "reader.js").read_text("utf8")),
        ("DATA", payload),
    ):
        tag = "@@" + name + "@@"
        check(html.count(tag) == 1, "invalid template " + tag)
        html = html.replace(tag, content)
    return html


def publish(create=False):
    data = dataset()
    doc = render(data)
    if create:
        with HTML.open("x", encoding="utf8", newline="\n") as f:
            f.write(doc)
    check(doc == HTML.read_text("utf8"), "different offline viewer")
    print(HTML.name, "data", digest(data), "page", text_hash(HTML))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    publish(p.parse_args().create)
