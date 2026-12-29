"""Live offline demonstration in a temporary directory. Separate from the sealed scores."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from random import Random
from shutil import copyfile
from tempfile import TemporaryDirectory

from concepts import Book, Episode
from .concepts.cases import Data
from .concepts.oracle import check_result, evaluate, exercise, require

JOBS, SWITCH, GRANT = 64, 32, 64


def new_job(rng: Random, number: int) -> Data:
    n = rng.randint(8, 14)
    need = rng.choice((1, 2, 9, 17, 18))
    items = []
    for i in range(18):
        k = rng.randint(0, n)
        x = "".join(rng.sample("1" * k + "0" * (n - k), n))
        items.append({"id": f"id-{i}", "x": x})
    return {
        "scope": f"copy{number}",
        "criterion": "changed",
        "fields": [f"flag-{i}" for i in rng.sample(range(1000), n)],
        "goal": {"at_least": need},
        "items": items,
        "budget": len(items),
    }


def measure(files: list[Path], dst: Path, x: str, overwrite: bool) -> int:
    # Every paid question starts with a fresh export. No pathname reaches the agent.
    current = files
    copyfile(files[0], dst)
    for bit in x:
        if bit == "1":
            if overwrite:
                copyfile(files[-1], dst)
            else:
                current = current[1:] + current[:1]
                copyfile(current[0], dst)
    require(dst.stat().st_size == files[0].stat().st_size, "length revealed identity")
    return int(dst.read_bytes() != files[0].read_bytes())


def run() -> Data:
    rng = Random("release-agent-physical-ring-v1")
    b = Book()
    left = GRANT
    log: list[Data] = []
    with TemporaryDirectory(prefix="concept-copies-") as scratch:
        root = Path(scratch)
        files = [root / (name + ".md") for name in "ABC"]
        for p in files:
            p.write_bytes(("# Document " + p.stem + "\n\nTrial export.\n").encode("utf8"))
        dst = root / "export.md"
        for number in range(JOBS):
            t = new_job(rng, number)
            overwrite = number >= SWITCH
            inputs = {r["id"]: r["x"] for r in t["items"]}
            widths = list(range(2, 8))
            e = Episode(b, t, widths=widths, budget=left)
            paid: dict[str, int] = {}
            extra: list[tuple[str, int]] = []
            restarts = 0
            while (step := e.decide())["status"] == "ask":
                if number in (0, SWITCH - 1, SWITCH, SWITCH + 1, JOBS - 1):
                    receipts = json.loads(json.dumps(e.result()["receipts"]))
                    e = Episode(
                        Book.load(b.export()), t, receipts=receipts, widths=widths, budget=left
                    )
                    require(e.decide() == step, "different choice after restart")
                    restarts += 1
                q = step["question"]
                x = q["input"]
                require(q["cost"] == 1, "unexpected charge")
                if step["channel"] == "delivery":
                    key = q["item"]
                    require(
                        not extra and key not in paid and inputs[key] == x,
                        "unmatched delivery",
                    )
                    y = measure(files, dst, x, overwrite)
                    paid[key] = y
                else:
                    require(2 <= len(x) <= 7 and len(extra) < left, "unlicensed study")
                    y = measure(files, dst, x, overwrite)
                    extra.append((x, y))
                e.receive({"ticket": q["ticket"], "value": y})
            report = e.result()
            out = report["delivery"]
            b = e.completed()
            left -= len(extra)
            require(out["readings"] == paid and out["spent"] == len(paid), "unpaid observation")
            require(report["research_spent"] == len(extra), "bad research account")

            # The blank control requests its own physical copies. The following
            # mathematical reference is used only after both runs have stopped.
            cold, _ = exercise(t, lambda i: measure(files, dst, t["items"][i]["x"], overwrite))

            def truth(word: str) -> int:
                return int("1" in word) if overwrite else int(word.count("1") % 3 != 0)

            actual = [truth(r["x"]) for r in t["items"]]
            check_result(t, paid, out, actual)
            check_result(t, cold["paid"], cold["verdict"], actual)
            require(all(truth(x) == v for x, v in extra), "wrong physical reading")
            memory = b.inspect(t["criterion"])
            m = memory.get("program", {})
            if number in (SWITCH - 1, JOBS - 1):
                require(
                    memory["state"] == "tested"
                    and all(
                        evaluate(m, x) == truth(x)
                        for n in range(1, 20)
                        for k in range(n + 1)
                        for x in ["0" * (n - k) + "1" * k]
                    ),
                    "missed physical regime",
                )
            log.append(
                {
                    "job": number + 1,
                    "fields": t["fields"],
                    "items": len(inputs),
                    "goal": t["goal"]["at_least"],
                    "answer": out["answer"],
                    "delivery": len(paid),
                    "research": len(extra),
                    "blank": cold["verdict"]["spent"],
                    "restarts": restarts,
                    "binding": out["binding"],
                    "prior": out["initial_memory"].get("program", {}).get("id"),
                    "memory": memory["state"],
                    "program": m.get("id"),
                    "evidence": out["evidence"],
                    "reads": [
                        {
                            "item": k,
                            "input": inputs[k],
                            "prediction": (out["initial_forecast"] or {}).get(k),
                            "value": v,
                        }
                        for k, v in paid.items()
                    ],
                    "experiments": [
                        {
                            "width": len(r["proposal"]["task"]["fields"]),
                            "cost": r["report"]["spent"],
                            "change": r["report"]["change"],
                            "predictions": r["proposal"].get("predictions"),
                            "observations": [
                                [item["x"], r["report"]["readings"][item["id"]]]
                                for item in r["proposal"]["task"]["items"]
                            ],
                        }
                        for r in report["experiments"]
                    ],
                }
            )
    totals = {k: sum(r[k] for r in log) for k in ("delivery", "research", "blank", "restarts")}
    require(totals["research"] == GRANT - left, "lost study fee")
    return {"jobs": log, "totals": totals}


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--json", action="store_true", help="show the complete evidence log")
    p.add_argument("--job", type=int, choices=range(1, JOBS + 1), help="show one job in detail")
    ns = p.parse_args()
    result = run()
    jobs = result["jobs"]
    if ns.json or ns.job:
        print(json.dumps(jobs[ns.job - 1] if ns.job else result, sort_keys=True, indent=2))
        return
    print("临时目录中的三份等长文件，先轮换，第 33 项起改为覆盖。判据始终是导出件内容是否改变。")
    for r in jobs:
        state = r["binding"]["state"]
        if (
            r["job"] in (1, SWITCH, SWITCH + 1, SWITCH + 2, SWITCH + 3, JOBS)
            or r["research"]
            or state == "withdrawn"
        ):
            meaning = {
                "original": "原用法仍相容",
                "none": "没有已验证的规则",
                "withdrawn": "已撤回旧规则",
                "rebound": "改用一种局部解释",
                "competing": "仍有多种解释",
            }[state]
            print(
                f"第 {r['job']:2} 项　{meaning}　实测 {r['delivery']}　研究 {r['research']}　结束时程序 {r['program'] or '无'}"
            )
    t = result["totals"]
    print(
        f"共 {len(jobs)} 项，实测 {t['delivery']}，研究 {t['research']}，从头核对 {t['blank']}，中断恢复 {t['restarts']} 次。"
    )
    print("加 --job 34 查看撤回依据和后续实验。")


if __name__ == "__main__":
    main()
