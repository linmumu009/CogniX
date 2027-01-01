"""Replay, blind endpoint check and budget summary for failed-edit pairs only."""
from __future__ import annotations
from argparse import ArgumentParser
from collections import Counter
from functools import lru_cache
import json
from checks.engineering.ledger import check
from checks.tenth.judge import score
from checks.tenth.sources import tree
from discovery.record import digest
from engineering.workspace import revision
from integrated_agent.runtime import Runtime
from .account import HERE, publish, records, account, cost
from .grading import key
from .replay import evidence
from .second_edit import SEAL, FROZEN, ARMS, contract, audit, execute

RESULT = HERE / "second_review.json"
SCORES = HERE / "second_grades.json"


@lru_cache(maxsize=1)
def data():
    cfg = contract()
    publish(SEAL, cfg)
    rows = json.loads(FROZEN.read_bytes())
    return rows, audit(rows, cfg)


class Replies:
    def __init__(self, row):
        self.row = row

    def ask(self, run, stage, turn, q):
        c = self.row["stages"][0]["calls"][turn]
        if "debit" in c:
            check(
                c["debit"]["request"] == digest(q)
                and c["debit"]["stage"] == stage
                and self.row["trial"]["key"] == run,
                "second draft question mismatch",
            )
        return {k: v for k, v in c.items() if k not in ("at", "kept")}


def replay():
    rows, _ = data()
    parents = {r["trial"]["key"]: r for r in records()}
    rt = Runtime()
    for i, row in enumerate(rows, 1):
        spec = row["trial"]
        got = execute(spec, parents[spec["origin"]], Replies(row), rt)
        check(
            digest(evidence(got)) == digest(evidence(row)),
            "follow-up replay mismatch " + spec["key"],
        )
        if i % 8 == 0:
            print("replayed second edit", i, flush=True)
    print(len(rows), "second edits verified")


def snapshot(r):
    h = r["trial"]["h"]
    files = tree(h) | r["delta"]
    check(revision(files) == r["stages"][0]["version"], "wrong second draft")
    return key(h, files), (h, files)


def grade(v8, create):
    rt = Runtime()
    table = {}
    for name, (h, files) in sorted(dict(map(snapshot, data()[0])).items()):
        a = score(rt, h, files)
        b = score(rt, h, files, v8)
        table[name] = dict(ok=a["ok"] and b["ok"], quickjs=a, v8=b)
    publish(SCORES, table, create)
    print(len(table), "distinct final follow-up copies", flush=True)


def summarize(rows):
    return {
        "n": len(rows),
        **{
            k: sum(v[k] for v in rows)
            for k in [
                "ok",
                "public",
                "escaped",
                "calls",
                "total_tokens",
                "input_tokens",
                "output_tokens",
                "unmetered",
                "reads",
                "model_reads",
                "trimmed",
                "tools",
                "edits",
            ]
        },
        "stops": dict(Counter(v["error"] for v in rows if v["error"])),
    }


def compare():
    rows, physical = data()
    grades = json.loads(SCORES.read_bytes())
    check(grades.keys() == dict(map(snapshot, rows)).keys(), "unscored follow-up")
    prefix = {}
    items = {}
    groups = {}
    for r in rows:
        t = r["trial"]
        (s,) = r["stages"]
        tag = digest([s["base"], s["actions"][:2], evidence(s["tests"][0])])
        check(prefix.setdefault(t["h"], tag) == tag, "varying first failure")
        sig = snapshot(r)[0]
        g = grades[sig]
        check(
            g["ok"] == all(not g[k]["bad"] for k in ("quickjs", "v8")),
            "inconsistent follow-up score",
        )
        passed = s["ready"] and not s["error"]
        ok = passed and g["ok"]
        actions = s["actions"][2:]
        calls = [c for c in s["calls"] if "debit" in c]
        item = dict(
            **t,
            **cost(calls),
            error=s["error"],
            ok=ok,
            public=passed,
            escaped=passed and not ok,
            copy=sig,
            first_failure=tag,
            tools=len(actions),
            edits=sum(x["plan"].get("op") == "apply" for x in actions),
            reads=sum(x["status"] in ("read", "search") for x in actions),
            model_reads=sum(
                w and x["status"] in ("read", "search")
                for x, w in zip(actions, s["model_actions"][2:], strict=True)
            ),
            trimmed=sum(c["at"] - c["kept"] for c in calls),
        )
        items[t["key"]] = item
        groups.setdefault(t["block"], {})[t["arm"]] = item
    complete = [
        b
        for b, rs in groups.items()
        if set(rs) == set(ARMS) and all(r["error"] != "allowance" for r in rs.values())
    ]
    by = {}
    for name, keep in {
        "all": lambda t: True,
        "real": lambda t: t["omit"] is None,
        "omission": lambda t: t["omit"] is not None,
        "first": lambda t: t["rep"] == 1,
        "repeat": lambda t: t["rep"] == 2,
    }.items():
        blocks = [b for b in complete if keep(groups[b]["independent"])]
        by[name] = {}
        for arm in ARMS:
            summary = summarize([groups[b][arm] for b in blocks])
            for label, better, worse in [
                ("full_only", "independent", arm),
                ("other_only", arm, "independent"),
            ]:
                summary[label] = [
                    b for b in blocks if groups[b][better]["ok"] and not groups[b][worse]["ok"]
                ]
            by[name][arm] = summary
    paid = cost(physical.values())
    primary = account()["physical"]
    joint = {
        k: paid[k] + primary[k]
        for k in ("calls", "unmetered", "input_tokens", "output_tokens", "total_tokens")
    }
    return dict(
        physical=paid, joint=joint, paths=len(rows), complete=complete, groups=by, items=items
    )


if __name__ == "__main__":
    p = ArgumentParser()
    p.add_argument("job", choices=["replay", "grade", "compare"])
    p.add_argument("--create", action="store_true")
    args = p.parse_args()
    if args.job == "replay":
        replay()
    else:
        if args.job == "grade":
            from checks.engineering_v8 import browser

            with browser() as (_, v8):
                grade(v8, args.create)
        report = compare()
        publish(RESULT, report, args.create)
        print(report["joint"], report["groups"]["all"])
