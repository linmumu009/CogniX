"""Local stage-nine reproducer. No model access, product writes or release integration."""

from __future__ import annotations

import argparse
from pathlib import Path
import sys

from decision_agent.model import fields, parse_json
from discovery.record import digest, encode
from premise_agent.bench import MODULE, Bench
from premise_agent.domain import Job
from premise_agent.review import examine
from premise_agent.search import Search


def schema_weight(s, depth=0):
    """Reject unsupported constraints rather than widen a user's declared input domain."""
    if depth > 5 or not isinstance(s, dict):
        raise ValueError("schema nesting")
    if "enum" in s:
        fields(s, "enumeration", "enum")
        if not isinstance(s["enum"], list) or not 1 <= len(s["enum"]) <= 32:
            raise ValueError("empty or excessive enumeration")
        for v in s["enum"]:
            if (
                not (v is None or type(v) in (bool, str, int))
                or (type(v) is int and abs(v) > 2**53 - 1)
                or len(encode(v)) > 120
            ):
                raise ValueError("scalar enumeration required")
        return 1
    if "anyOf" in s:
        fields(s, "union", "anyOf")
        if not isinstance(s["anyOf"], list) or not 1 <= len(s["anyOf"]) <= 4:
            raise ValueError("union size")
        return sum(schema_weight(v, depth + 1) for v in s["anyOf"])

    def interval(a, b, lo, hi):
        m, n = s.get(a, 0), s.get(b)
        if type(m) != int or type(n) != int or not lo <= m <= n <= hi:
            raise ValueError("finite bounds required")

    t = s.get("type")
    if t == "boolean":
        fields(s, t, "type")
    elif t == "integer":
        fields(s, t, "type minimum maximum")
        interval("minimum", "maximum", -(2**31), 2**31 - 1)
    elif t == "string":
        fields(s, t, "type maxLength", "minLength")
        interval("minLength", "maxLength", 0, 128)
    elif t == "array":
        fields(s, t, "type items maxItems", "minItems")
        interval("minItems", "maxItems", 0, 8)
        return 1 + s["maxItems"] * schema_weight(s["items"], depth + 1)
    elif t == "object":
        fields(s, t, "type properties required additionalProperties")
        p = s["properties"]
        req = s["required"]
        if not (
            s["additionalProperties"] is False
            and isinstance(p, dict)
            and isinstance(req, list)
            and all(isinstance(k, str) and k in p for k in req)
            and all(k.isascii() and k.isidentifier() for k in p)
        ):
            raise ValueError("closed object with simple property names required")
        return 1 + sum(schema_weight(value, depth + 1) for value in p.values())
    else:
        raise ValueError("unsupported schema")
    return 1


def inputs(path):
    if path is None:
        from checks.premises.tasks import get, build
        from checks.premises.pairs import controlled

        j = get("radius")
        return j, build("diff", j.legacy), controlled("radius", True)
    if path.stat().st_size > 96_000:
        raise ValueError("input file too large")
    raw = parse_json(path.read_text("utf-8-sig"))
    fields(raw, "job", "request schema calls original current")
    spec = raw["schema"]
    if schema_weight(spec) > 48 or spec.get("type") != "object":
        raise ValueError("small record schema required")
    if not all(
        isinstance(raw[k], str) and 1 <= len(raw[k]) <= 12000
        for k in ("request", "original", "current")
    ):
        raise ValueError("nonempty job and source strings required")
    if not isinstance(raw["calls"], list) or not 2 <= len(raw["calls"]) <= 12:
        raise ValueError("expected 2 to 12 recorded calls")
    runner = {MODULE: raw["original"]}
    authority = digest(["return-and-preserve-argument-v1", spec, raw["original"], runner])
    job = Job(raw["request"], spec, raw["calls"], raw["original"], authority)
    return job, runner, raw["current"]


def unavailable(q):
    raise ValueError("no model is attached to the local exercise")


def investigate(job, runner, code, authorized=False, policy="local"):
    if policy not in ("local", "fixed"):
        raise ValueError("local selectors only")
    search = Search(job, job.legacy, code)
    if not authorized:
        return {"status": "plan_only", "candidates": search.choose(policy, 6)}
    bench = Bench(job, runner)
    initial = bench.green(code)
    if any(r["state"] != "same" for r in initial):
        return {"status": "failed_existing", "records": initial}
    r = examine(bench, code, search, policy, unavailable)
    status = (
        "confirmed"
        if r["proof"]
        else "undetermined"
        if any(p["state"] != "same" for p in r["measurements"])
        else "no_counterexample"
    )
    return {"status": status, **r}


def folded_example(name):
    from checks.premises import ledger, campaign
    from checks.premise_review import evidence, fold

    r = next(item for item in ledger.records() if item["trial"]["key"] == "p013")
    bench = campaign.bench_for(r["trial"]["task"])
    return bench.job, bench.spec_runner, fold.patches(evidence.editions(r)["start"])[name]


def reinsert(job, runner, code, *, authorized=False, limit=6, combine=False, previous=None):
    from premise_feedback import candidates, ordered
    from premise_agent.domain import walk
    from premise_interaction import interventions, verify_change

    if type(limit) != int or not 1 <= limit <= 256:
        raise ValueError("feedback budget must be between 1 and 256")
    if previous is not None and not combine:
        raise ValueError("prior measurements require paired changes")
    slots = sum(len(v) + 1 for x in job.points() for _, v in walk(x) if isinstance(v, str))
    symbols = {
        ch for c in job.calls for _, s in walk(c["output"]) if isinstance(s, str) for ch in s
    }
    if slots * len(symbols) > 20000:
        raise ValueError("too many character positions")
    opts = interventions(job)["both"] if combine else list(candidates(job))
    plan = [{"edits": [opts[i]["path"]], **opts[i]} for i in ordered(opts)[:limit]]
    if not plan:
        return {"status": "no_hypothesis", "candidates": []}
    if not authorized:
        return {"status": "plan_only", "candidates": plan}
    bench = Bench(job, runner)
    visible = bench.green(code)
    if any(r["state"] != "same" for r in visible):
        return {"status": "failed_existing", "records": visible}
    if previous is not None and any(r["state"] != "same" for r in bench.green(previous)):
        return {"status": "failed_previous"}
    out = {
        "status": "no_counterexample",
        "selected": [],
        "measurements": [],
        "available": len(opts),
        "unresolved": [],
    }
    step = 3 if limit <= 6 else 12
    for start in range(0, len(plan), step):
        items = plan[start : start + step]
        batch = bench.read(code, [p["input"] for p in items], "reinsert")
        out["selected"].extend(items)
        out["measurements"].extend(batch)
        for i, (point, r) in enumerate(zip(items, batch, strict=True), start):
            if r["state"] == "different":
                proof = bench.certify(code, point["control"], r)
                if proof and previous is None:
                    out.update(status="confirmed", index=i, proof=proof)
                    return out
                if proof:
                    prior = bench.read(previous, [point["input"]], "prior")[0]
                    trace = verify_change(bench, previous, code, point, prior, proof)
                    if trace:
                        if trace["status"] == "introduced":
                            out.update(status="introduced", index=i, proof=proof, change=trace)
                            return out
                        if "proof" not in out:
                            out.update(status="persistent", index=i, proof=proof, change=trace)
                        continue
            if r["state"] != "same":
                out["unresolved"].append(i)
                if "proof" not in out:
                    out["status"] = "undetermined"
    return out


def main():
    parser = argparse.ArgumentParser(description="从公开调用中选择新的实验。省略文件使用补丁搜索示例。")
    parser.add_argument("job", nargs="?", type=Path)
    parser.add_argument("--preserve-all", action="store_true", help="声明整个输入格式内均须兼容原实现，并在隔离虚拟机中检验。")
    parser.add_argument("--fixed", action="store_true", help="改用固定扩查顺序。")
    parser.add_argument("--json", action="store_true", help="打印完整的结构化记录。")
    parser.add_argument(
        "--all-combinations", action="store_true", help="复核所有声明的标量枚举参数组合，最多 4096 种。"
    )
    parser.add_argument("--previous", type=Path, help="修复前的自包含 JS 文件，用于核对修复前后的变化。")
    parser.add_argument(
        "--fold", choices=("current", "constant", "indent"), help="复核真实 YAML 漏放或其两种调查修法。"
    )
    parser.add_argument("--feedback", action="store_true", help="把输出才出现的字符插回输入。")
    parser.add_argument("--combine", action="store_true", help="在插入新字符的同时交换另一个位置的标量。")
    parser.add_argument("--limit", type=int, help="字符插入最多试几项，默认 6，上限 256。")
    a = parser.parse_args()
    if a.fold and a.job:
        parser.error("--fold 使用存档内的示例，不再接受外部任务。")
    if (a.limit is not None or a.combine) and not a.feedback:
        parser.error("--limit 和 --combine 只用于 --feedback。")
    if a.feedback and (a.fixed or a.all_combinations):
        parser.error("一次只能选择一种检查。")
    if a.previous and (not a.job or not a.preserve_all or not (a.all_combinations or a.combine)):
        parser.error("--previous 需要自定义任务、--preserve-all 和全查或组合检查。")
    if a.all_combinations and (not a.job or not a.preserve_all or a.fixed):
        parser.error("全查需要自定义任务和 --preserve-all，不适用 --fixed。")
    try:
        task = folded_example(a.fold) if a.fold else inputs(a.job)
        prior = None
        if a.previous:
            if a.previous.stat().st_size > 48000:
                raise ValueError("previous source too large")
            prior = a.previous.read_text("utf-8-sig")
            if not 1 <= len(prior) <= 12000:
                raise ValueError("expected a small previous module")
        elif a.combine and a.preserve_all and a.fold in ("constant", "indent"):
            prior = folded_example("current")[2]
        if a.feedback:
            result = reinsert(
                *task,
                authorized=a.preserve_all,
                limit=6 if a.limit is None else a.limit,
                combine=a.combine,
                previous=prior,
            )
        elif a.all_combinations:
            from premise_compare import compare_all

            result = compare_all(*task, previous=prior, authorized=a.preserve_all)
        else:
            result = investigate(
                *task, authorized=a.preserve_all, policy="fixed" if a.fixed else "local"
            )
    except (ValueError, TypeError, OSError, KeyError, OverflowError, RecursionError) as err:
        parser.error("请检查任务、公开记录和输入格式。" + str(err)[:150])
    if a.json:
        print(encode(result))
        return
    names = {
        "plan_only": "只生成实验计划，未执行候选。",
        "failed_existing": "旧验收未通过，无法进入复查。",
        "confirmed": "已重复确认违反兼容约定。",
        "bounded_match": "原库与当前件在声明的全部组合中两次读数一致。",
        "undetermined": "存在未取得的读数，无法确认。",
        "no_hypothesis": "没有符合条件的字符干预。没有执行新实验。",
        "failed_previous": "修复前的程序未通过公开验收，无法归因。",
        "introduced": "已确认同一输入在修复前正确，修复后新增错误。",
        "persistent": "已确认该输入修复前后都失败。未确认有新增错误。",
        "no_counterexample": "本轮没有发现反例，其他输入尚未验证。",
    }
    print(names[result["status"]])
    if "size" in result:
        c = result["counts"]
        print("全部组合", result["size"], "相同", c["same"], "不同", c["different"], "未知", c["unknown"])
        if result.get("condition"):
            print("一个可复现实验", encode(result["condition"]))
        if "prior" in result:
            prev = result["prior"]
            x = prev["counts"]
            print(
                "修复前后  保持合格",
                x["stable"],
                "旧错修好",
                x["fixed"],
                "仍不合格",
                x["persistent"],
                "新增错误",
                x["introduced"],
                "未知",
                x["unknown"],
            )
            if prev["condition"]:
                print("新增错误的条件", encode(prev["condition"]))
            if prev.get("example"):
                print("新增错误的一个输入", encode(prev["example"]["after"]["input"]))
        print("读数摘要", result["digest"])
    if "available" in result:
        print("本轮已检查", len(result["measurements"]), "个输入，共有", result["available"], "个不同候选。")
    if result.get("unresolved"):
        print("另有未决读数", len(result["unresolved"]))
    if result.get("change"):
        trace = result["change"]
        print("对照、单独交换和单独插入在修复前后均通过" if trace["isolated"] else "单独改变一个条件也可能触发违约")
        print("修复前", encode(trace["before"][-1]["actual"]))
        print("四组对照证据", trace["certificate"])
    rows = result.get("selected", result.get("candidates", []))
    if len(rows) > 12:
        print("仅列前六项和已确认的反例。使用 --json 查看完整记录。")
    for i, p in enumerate(rows):
        if len(rows) > 12 and i >= 6 and result.get("index") != i:
            continue
        mark = "*" if result.get("index") == i else " "
        print(f"{mark}{i+1}  对照 {p['control']+1}  {encode(p['input'])}  变化 {', '.join(p['edits'])}")
    if result.get("proof"):
        failure = result["proof"]["repeat"]
        print("原实现", encode(failure["reference"]))
        print("候选件", encode(failure["actual"]))
        print("证据", result["proof"]["certificate"])


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf8")
    main()
