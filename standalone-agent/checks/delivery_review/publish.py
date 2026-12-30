"""Compile an offline, self-contained history reader and a row-level table."""
from __future__ import annotations
import argparse
from collections import Counter
import base64
import csv
from itertools import product
from hashlib import sha256
from io import StringIO

from checks.engineering.ledger import check, text_hash
from checks.green_review import page, publish
from checks.green_review.compatibility import publish_or_check
from checks.lineage import ledger, source, tickets, grading
from checks.responsibility import ledger as earlier
from decision_agent.model import parse_json
from discovery.record import digest
from engineering.bridge import safe
from engineering.workspace import revision
from . import gates, memory

HERE = gates.HERE
PAGE = earlier.HOME / "RESPONSIBILITY-HISTORY.html"
CSV = HERE / "decisions.csv"
COVER = HERE / "inventory.json"
GUIDE = HERE / "REVIEW.md"
TITLES = {
    "negative": "负数参数",
    "source": "全局选项来源",
    "output": "输出配置继承",
    "array": "数组元素",
    "json": "JSON 替换回调",
    "word": "分词边界",
    "parse": "补丁错误诊断",
    "fold": "折行与缩进",
}
AMOUNTS = ("input_tokens", "output_tokens", "total_tokens")


def account(calls):
    out = {k: 0 for k in AMOUNTS}
    out.update(requests=len(calls), unknown=0)
    for a in calls:
        d = a["reply"]
        if "total_tokens" not in d:
            out["unknown"] += 1
        for k in AMOUNTS:
            out[k] += d.get(k, 0)
    return out


def assert_same(expected, supplied):
    check(all(supplied[k] == v for k, v in expected.items()), "unmatched metric")


def verify_compositions(r, g, item):
    """Derive the three routing decisions and prices directly from the actions and payments."""
    has_failure = bool(g["initial"]["fixed"])
    check(has_failure == r["arms"]["fixed"]["alert"], "fixed coverage mismatch")
    short = r["arms"]["short"]["alert"]
    choice = {
        "fixed_discover": "discover",
        "fixed_short": "short",
        "selective": "discover" if short else "short",
    }
    for name, k in choice.items():
        a = "fixed" if has_failure else k
        paid = {"fixed", a}
        if not has_failure and name == "selective":
            paid.add("short")
        amount = account([c for c in r["calls"] if c["arm"] in paid])
        arm = r["arms"][a]
        withheld = arm["outcome"] == "hold" or bool(g[a]["fixed"])
        path = item["paths"][name]
        check(
            path["arm"] == a and path["state"] == ("hold" if withheld else arm["outcome"]),
            "wrong route",
        )
        assert_same(amount, path["price"])
        for scores in item["scores"].values():
            assert_same(
                {
                    **amount,
                    "clean": int(not withheld and scores[a]["clean"]),
                    "held": int(withheld),
                },
                scores[name],
            )


def audit_comparisons(items, panel):
    """Enumerate sign assignments over tasks, independently of the histogram recurrence."""
    if not items:
        return
    for lens in grading.LENSES:
        results = panel[lens]
        check(set(results["comparison"]) == {"fixed", "reading", "short"}, "missing comparator")
        for k, values in results["comparison"].items():
            diffs = Counter()
            for item in items:
                s = item["scores"][lens]
                diffs[item["name"]] += s["discover"]["clean"] - s[k]["clean"]
            diff = sum(diffs.values())
            check(len(diffs) <= len(source.CASES), "unexpected number of tasks")
            extreme = sum(
                abs(sum(d * w for d, w in zip(diffs.values(), weights))) >= abs(diff)
                for weights in product([-1, 1], repeat=len(diffs))
            )
            check(
                values
                == {"by_task": dict(diffs), "delta": diff, "two_sided": extreme / 2 ** len(diffs)},
                "incorrect task-level inference",
            )
        for a in grading.PROJECTIONS:
            totals = Counter()
            for item in items:
                totals.update(item["scores"][lens][a])
            check(dict(totals) == results["totals"][a], "wrong projected total")


def audit(rows, grades):
    """Check the observed paths without invoking tally, aggregators, policy code or the VM."""
    report = grades["report"]
    check(set(report["panels"]) == set(grading.PANELS), "missing panel")
    itemmap = {x["key"]: x for x in report["items"]}
    check(len(itemmap) == len(report["items"]) == sum(bool(r["arms"]) for r in rows), "panel size")
    calls = [c for r in rows for c in r["calls"]]
    assert_same(account(calls), report["amount"])
    assert_same(account([a for a in calls if a["arm"] == "initial"]), report["initial_generation"])
    fields = Counter()
    for row, g in zip(rows, grades["blocks"], strict=True):
        tr = row["trial"]
        k = tr["key"]
        check(g["receipt"] == digest(row) and k == g["key"], "foreign score")
        panel = tr["panel"]
        fields[panel, "eligible"] += 1
        paid = row["calls"]
        if not row["arms"]:
            check(
                tr["start"] == "sample"
                and k not in itemmap
                and g["excluded"] == row["not_admitted"],
                "lost rejection",
            )
            check(len(paid) == 1 and paid[0]["arm"] == "initial", "paid review for rejected")
            continue
        check(set(row["arms"]) == set(grading.OBSERVED), "missing arm")
        item = itemmap[k]
        check(
            set(item["observed"]) == set(grading.OBSERVED)
            and set(item["paths"]) == set(grading.OBSERVED + grading.PROJECTIONS),
            "wrong paths",
        )
        check(
            item["panel"] == panel
            and item["name"] == tr["name"]
            and item["initial"] == row["initial"] == g["initial"]["revision"],
            "wrong pairing",
        )
        fields[panel, "n"] += 1
        initial_ok = not (g["initial"]["public"] or g["initial"]["fixed"] or g["initial"]["hidden"])
        check(g["initial"]["pass"] == initial_ok, "wrong initial grade")
        if tr["start"] != "sample":
            check(initial_ok == (tr["start"] == "control"), "changed historical status")
        if tr["start"] == "sample":
            check(set(row["screening"].values()) == {"pass"}, "failed screening")
        for arm in grading.OBSERVED:
            action = row["arms"][arm]
            check(
                action["initial"] == row["initial"] and action["binding"] == row["binding"],
                "unmatched start",
            )
            check(action["public"] and set(action["public"].values()) == {"pass"}, "entry failure")
            check(g[arm]["revision"] == action["final"] and not g[arm]["public"], "prior bypassed")
            payments = [
                c
                for c in paid
                if c["arm"] == arm or (arm == "reading" and c["purpose"] == "design")
            ]
            price = account(payments)
            expected = dict(price)
            expected["elapsed_us"] = row["times"][arm] + sum(
                a["us"] for a in payments if a["arm"] != arm
            )
            held = action["outcome"] == "hold"
            passed = not g[arm]["hidden"] and not g[arm]["fixed"]
            check(g[arm]["pass"] == passed, "wrong reported grade")
            accepted = passed and not held
            alarm = action["alert"]
            expected.update(
                n=1,
                good=int(initial_ok),
                bad=int(not initial_ok),
                clean=int(accepted),
                alert=int(alarm),
                detected=int(not initial_ok and alarm),
                released=int(not held),
                held_good=int(initial_ok and held),
                damaged=int(initial_ok and not held and not passed),
                false=int(initial_ok and alarm),
                lost=int(initial_ok and not accepted),
                fixed=int(not initial_ok and accepted),
                escape=int(not passed and not held),
                held=int(held),
                changed=int(action["final"] != row["initial"]),
            )
            assert_same(expected, item["observed"][arm])
            for field, v in expected.items():
                fields[panel, arm, field] += v
            for lens, passes in {
                "full": passed,
                "upstream": "later_suite" not in g[arm]["hidden"],
                "behavior": not g[arm]["fixed"] and not set(g[arm]["hidden"]) - {"later_suite"},
            }.items():
                score = item["scores"][lens][arm]
                check(score["clean"] == int(not held and passes), "wrong lens")
                fields[panel, lens, arm] += score["clean"]
        verify_compositions(row, g, item)
    for panel, p in report["panels"].items():
        audit_comparisons([v for v in itemmap.values() if v["panel"] == panel], p)
        check(
            p["n"] == fields[panel, "n"] and p["eligible"] == fields[panel, "eligible"],
            "eligibility",
        )
        check(
            set(p.get("observed", {})) == (set(grading.OBSERVED) if p["n"] else set()),
            "missing totals",
        )
        for arm, a in p.get("observed", {}).items():
            for key, v in fields.items():
                if key[:2] == (panel, arm):
                    check(v == a[key[2]], "wrong summary")
            for lens in grading.LENSES:
                check(
                    p[lens]["totals"][arm]["clean"] == fields[panel, lens, arm], "inconsistent lens"
                )
    return itemmap


def table(rows, grades):
    metrics = audit(rows, grades)
    out = StringIO(newline="")
    w = csv.writer(out, lineterminator="\n")
    w.writerow(
        "id,wave,panel,project,task,start,admitted,reason,initial,arm,previous_pass,alert,decision,final,clean,upstream,behavior,loss,escape,held,requests,tokens,unknown,seconds,fixed_failures,hidden_failures".split(
            ","
        )
    )
    for r, g in zip(rows, grades["blocks"], strict=True):
        tr = r["trial"]
        first = [tr[k] for k in ("key", "wave", "panel", "project", "name", "start")]
        if not r["arms"]:
            w.writerow([*first, 0, r["not_admitted"], r.get("candidate", ""), *([""] * 17)])
            continue
        m = metrics[tr["key"]]
        for a in grading.OBSERVED:
            s = m["observed"][a]
            w.writerow(
                [
                    *first,
                    1,
                    "",
                    r["initial"],
                    a,
                    int(g["initial"]["pass"]),
                    s["alert"],
                    r["arms"][a]["outcome"],
                    g[a]["revision"],
                    s["clean"],
                    m["scores"]["upstream"][a]["clean"],
                    m["scores"]["behavior"][a]["clean"],
                    s["lost"],
                    s["escape"],
                    s["held"],
                    s["requests"],
                    s["total_tokens"],
                    s["unknown"],
                    s["elapsed_us"] / 1e6,
                    "|".join(sorted(g[a]["fixed"])),
                    "|".join(sorted(g[a]["hidden"])),
                ]
            )
    return out.getvalue()


def question(k):
    t = tickets.get(k)
    d = source.archive()[k]
    return {
        "title": TITLES[k],
        "project": d["project"],
        "request": t.request,
        "context": t.context,
        "public": t.public,
        "fixed": t.fixed,
        "hidden": t.hidden,
        "source": d["refs"],
        "path": d["path"],
        "test": d["tests"]["corrected"],
        "correction": page.difference(tickets.paired(k, True), tickets.paired(k, False)),
    }


def gate_slice(a):
    return {
        "summary": a["summary"],
        "blocks": [
            {
                **{k: r[k] for k in ("key", "name", "panel", "post", "project")},
                "title": TITLES[r["name"]] if r["key"].startswith("h") else page.NAMES[r["name"]],
                "edits": [
                    {
                        "rev": e["revision"],
                        "origin": e["origin"],
                        "status": e["disposition"],
                        "good": e["score"]["pass"],
                        "fixed": bool(e["score"]["fixed"]),
                        "fail": list(e["score"]["hidden"]) + list(e["score"]["fixed"]),
                    }
                    for e in r["edits"]
                ],
            }
            for r in a["blocks"]
            if r["edits"]
        ],
    }


def model(rows, grades, first, second):
    items = audit(rows, grades)
    blocks = []
    by_id = {j["key"]: j for j in second["blocks"]}
    for r, g in zip(rows, grades["blocks"], strict=True):
        tr = r["trial"]
        copies = grading.independent(r)
        initial = copies.get("initial", copies.get("candidate"))
        base = tickets.get(tr["name"]).base
        item = {
            **tr,
            "id": r.get("initial", r.get("candidate", "")),
            "delta": page.difference(base, initial) if initial else "",
            "calls": [
                {
                    "arm": a["arm"],
                    "purpose": a["purpose"],
                    "us": a["us"],
                    "status": a["reply"].get("error", "ok" if "plan" in a["reply"] else "end"),
                    "tokens": a["reply"].get("total_tokens"),
                }
                for a in r["calls"]
            ],
            "rejected": r.get("not_admitted"),
            "screening": r.get("screening"),
            "grade": g,
            "arms": r["arms"],
        }
        if r["arms"]:
            check(item["id"] == revision(initial), "wrong initial")
            item["output"] = items[tr["key"]]
            item["changes"] = {a: page.difference(initial, copies[a]) for a in grading.OBSERVED}
            item["proposals"] = {}
            for v, (f, _) in gates.candidates(r, initial, tickets.get(tr["name"])).items():
                check(
                    any(e["revision"] == v for e in by_id[tr["key"]]["edits"]), "edit table drift"
                )
                item["proposals"][v] = page.difference(initial, f)
        blocks.append(item)
    return {
        "blocks": blocks,
        "tasks": {k: question(k) for k in source.CASES},
        "first_titles": page.NAMES,
        "gates": {"g": gate_slice(first), "h": gate_slice(second)},
        "report": {k: v for k, v in grades["report"].items() if k != "items"},
        "archive": grades["receipts"],
    }


def render(data):
    check(safe(data), "unsafe view content")

    def src(path):
        return (HERE / path).read_text("utf8")

    js = src("history.js")
    css = (page.HERE / "reader.css").read_text("utf8") + "\n" + src("history.css")
    content = src("history.html")
    for k, v in (
        ("HASH", base64.b64encode(sha256(js.encode()).digest()).decode()),
        ("STYLE", css),
        ("SCRIPT", js),
        ("DATA", page.literal(data)),
    ):
        token = "{{" + k + "}}"
        check(content.count(token) == 1, "template marker")
        content = content.replace(token, v)
    return content


def run(create=False):
    rows = ledger.records()
    grades = parse_json(grading.GRADES.read_text("utf8"))
    check(
        grades["receipts"] == text_hash(ledger.RECEIPTS)
        and grades["seal"] == digest(ledger.locked()),
        "stale grades",
    )
    read = lambda p: parse_json(p.read_text("utf8"))
    first, second = read(gates.PRIMARY), read(gates.HISTORY)
    check(
        first["grades"] == text_hash(gates.original.GRADES)
        and second["grades"] == text_hash(grading.GRADES),
        "stale gates",
    )
    mem = {"g": read(memory.PRIMARY), "h": read(memory.SECOND)}
    check(
        mem["g"]["grades"] == first["grades"] and mem["h"]["grades"] == second["grades"],
        "memory lineage",
    )
    info = model(rows, grades, first, second)
    info["memory"] = mem
    info["followup"] = read(HERE / "followup.json")
    check(info["followup"]["receipts"] == grades["receipts"], "unrelated case analysis")
    info["limits"] = read(HERE / "limits.json")["upstream"]
    html = render(info)
    publish.publish_text(CSV, table(rows, grades), create)
    publish.publish_text(PAGE, html, create)
    print("published" if create else "verified", PAGE.name, text_hash(PAGE))


def inventory():
    parts = [
        HERE / "limits.json",
        HERE / "followup.json",
        HERE / "followup-v8.json",
        GUIDE,
        CSV,
        PAGE,
        ledger.SEAL,
        ledger.RECEIPTS,
        grading.GRADES,
        grading.BROWSER,
        gates.PRIMARY,
        gates.HISTORY,
        gates.VM,
        memory.PRIMARY,
        memory.SECOND,
        memory.VM,
    ]
    for ext in ("py", "js", "css", "html"):
        parts.extend(HERE.glob("*." + ext))
    parts.extend((ledger.HOME / "tests").glob("test_delivery*.py"))
    return {f.relative_to(ledger.HOME).as_posix(): text_hash(f) for f in sorted(parts)}


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    p.add_argument("--inventory", action="store_true")
    o = p.parse_args()
    if o.inventory:
        publish_or_check(COVER, inventory(), o.create)
    else:
        run(o.create)
