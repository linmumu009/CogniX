"""Build a self-contained Chinese walkthrough. Never run a proposal in the viewer."""
from __future__ import annotations

import argparse

from checks.eleven.campaign import archive, schedule
from checks.eleven.services import reference
from checks.eleven_extra import campaign as extra
from checks.eleven_extra.score import FILE as ADDITIONAL
from checks.eleven_guard.score import FILE as FINAL
from checks.eleven_boundary.score import FILE as WIDE
from checks.eleven_witness.score import FILE as ACTIONS, RESULT as OUTCOME
from checks.eleven_witness.panels import original, more
from checks.eleven_witness.campaign import proposals
from checks.engineering.ledger import check
from deliberation.choice import POLICIES
from deliberation.loop import observed
from deliberation.work import module
from discovery.record import load, encode
from engineering.workspace import revision
from .analysis import SUMMARY, checked, failures
from .audit import HERE
from .sensitivity import PATH

OUTPUT = HERE.parents[1] / "DELIBERATION.html"
TITLE = {
    "path": ("路径归一化", "合并多余斜线时，开头的双斜线和结尾的斜线是否保留？"),
    "lines": ("文本分行", "哪些字符能换行，末尾换行会不会多出一行？"),
    "indent": ("多行缩进", "首行、空行和制表符如何影响公共缩进？"),
    "query": ("查询参数", "加号表示空格还是加号？空值或没有等号的参数要不要保留？"),
    "csv": ("CSV 字段", "字段前的空格和反斜线分别应怎样解析？"),
    "tabs": ("制表宽度", "每个制表符需要补到第几列？"),
    "fold": ("检索词归一化", "哪些字符应当视作相同，怎样分解并统一大小写？"),
    "glob": ("通配符", "匹配是否区分大小写？通配符能否直接匹配隐藏文件？"),
    "title": ("英文标题", "如何处理标点两侧的字母和连续空白？"),
    "decimal": ("十进制舍入", "保留两位小数，正好居中时向偶数还是向远离零的方向舍入？"),
    "bisect": ("有序插入", "遇到重复的键时，应该插入到左侧还是右侧？"),
    "ext": ("文件后缀", "遇到多个点时，是返回最后一级还是完整后缀？"),
}


def pack(step):
    check(step["receipts"][0] == step["receipts"][2], "cannot present unstable call")
    return dict(
        plan=step["plan"],
        live=step["live"],
        after=step["after"],
        removed=step["withdrawn"],
        moved=step["retracted"],
        left=step["remaining"],
        price=step["price"],
        input=step["input"],
        actual=step["receipts"][0]["output"],
        forecast=step["commitment"],
        retested=[r["id"] for r in step["repeat"]],
    )


def witnesses():
    result = load(OUTCOME)
    model = [revision(module(b)) for b in proposals()[0]]
    index = {encode(p): i for i, p in enumerate(original() + more())}
    controls = {}
    for key, record in load(ACTIONS).items():
        report = result["report"][key]
        trials = []
        for trial in record["trials"]:
            if trial["section"] != "unseen":
                continue
            path = trial["path"]
            decision = path["decision"]
            prior = record["start"]
            after = path["version"]
            gr = report["grades"]
            event = dict(
                corrected=prior != after,
                initial=len(gr[prior]["wrong"]),
                final=len(gr[after]["wrong"]),
                passed=gr[after]["ok"],
                calls=decision["lookups"],
                verified=path["delivery"]["observations"],
                version=after,
            )
            if decision["steps"]:
                step = decision["steps"][0]
                i = index[encode(step["input"])]
                readings = [result["table"][v]["values"][i] for v in model]
                event.update(
                    input=step["input"],
                    drafts=readings,
                    agree=len(set(map(encode, readings))) == 1,
                    codepoints=" ".join(f"U+{ord(c):04X}" for c in step["input"]["s"]),
                    leader=step["predictions"][0],
                    standard=step["predictions"][1],
                    answer=step["receipts"][0]["output"],
                )
            trials.append(event)
        controls[key] = dict(trials=trials, stats=report["counters"]["unseen"])
    return controls


def summary(data):
    stats = load(SUMMARY)
    bank = checked(data)
    tasks = []
    for r, (d, m, spec), row in zip(data["items"], schedule(), stats["items"], strict=True):
        key = d.name
        points = d.public + d.menu + d.holdout
        versions = row["ranking"]
        cells = [bank[key][v]["cells"] for v in versions]
        goal = [reference(key, m, x) for x in points]
        if m == 0:
            title, desc = TITLE[key]
            topic = dict(
                name=key,
                title=title,
                desc=desc,
                text=d.text,
                drafts=extra.sources(data, r)[0],
                versions=versions,
                points=points,
                prices=[o.cost for o in d.task(0).offers],
                predicted=cells,
                configs=[],
            )
            tasks.append(topic)
        check(topic["versions"] == versions and row["id"] == f"{key}-{m}", "unpaired viewer")
        errors = [failures(bank[key][v], m) for v in versions]
        for i, values in enumerate(cells):
            check(
                [j for j, y in enumerate(goal) if encode(observed(y)) != encode(values[j])]
                == errors[i],
                "engine disagreement requires annotation",
            )
        flags = {}
        for arm in POLICIES:
            path = r["paths"][arm]
            decision = path["decision"]
            delivery = path["delivery"]
            flags[arm] = dict(
                choice=row["arms"][arm]["after"],
                cost=row["arms"][arm]["cost"],
                ok=row["arms"][arm]["ok"],
                errors=row["arms"][arm]["errors"],
                end=decision["reason"],
                live=decision["live"],
                initial=decision["initial"],
                steps=[pack(step) for step in decision["steps"]],
                bound=delivery["ticket"],
                actions=[[a["plan"]["op"], a["status"]] for a in delivery["actions"]],
                verified=delivery["observations"],
            )
        topic["configs"].append(
            dict(
                target=goal,
                id=row["id"],
                good=row["good"],
                errors=errors,
                arms=flags,
                cut=spec["cut"],
            )
        )
    return dict(
        topics=tasks,
        totals=stats["summary"],
        credits=load(PATH)["credits"],
        extra=load(ADDITIONAL)["summary"],
        guard=load(FINAL)["summary"],
        wider=load(WIDE)["summary"],
        witnesses=witnesses(),
        audit=stats["account"]["archive"],
    )


def render(create=False):
    html = (HERE / "reader.html").read_text("utf8")
    js = (HERE / "reader.js").read_text("utf8")
    check("</script" not in js.lower(), "script delimiter")
    check(html.count("__DATA__") == html.count("__CODE__") == 1, "missing template")
    payload = (
        encode(summary(archive()))
        .replace("<", r"\u003c")
        .replace(">", r"\u003e")
        .replace("&", r"\u0026")
    )
    page = html.replace("__CODE__", js).replace("__DATA__", payload)
    if create:
        OUTPUT.write_text(page, encoding="utf8", newline="\n")
    else:
        check(page == OUTPUT.read_text("utf8"), "outdated walkthrough")
    return len(page)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    print(OUTPUT.name, render(p.parse_args().create))
