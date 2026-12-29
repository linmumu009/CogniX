"""Offline reproduction of a learned reason to audit, using real files in a temporary directory."""

from __future__ import annotations

import argparse
from collections import Counter
from copy import deepcopy
from pathlib import Path
from random import Random
from tempfile import TemporaryDirectory

from decision_agent.model import parse_json
from discovery.agent import Agent as Original
from discovery.operate import operate
from discovery.record import Data, digest, encode, load
from reflection import Agent, work
from relations.agent import work as recorded_work
from .concepts.oracle import require
from .discovery.performance import Tape
from .discovery.suspicion import scaled
from .discovery.worlds import project
from .relations import __main__ as original
from .relations import cases
from .short_tables import __main__ as extension
from .short_tables.recurrent import pressure, miss


class Directory:
    """Check overlapping four-symbol keys, exporting one occupancy byte per observation."""

    def __init__(self, root: Path):
        self.keys = root / "occupied"
        self.keys.mkdir()
        for name in ("1011", "1100"):
            (self.keys / name).write_bytes(b"reserved")
        self.status = root / "status.bin"
        self.mode = "stable"
        self.measured: Counter[str] = Counter()

    def observe(self, phase: str, scope: str, item: str, x: str) -> int:
        require(len(x) >= 4 and set(x) <= {"0", "1"}, "invalid directory key")
        self.measured[phase] += 1
        hit = any((self.keys / x[i : i + 4]).is_file() for i in range(len(x) - 3))
        # In the controlled fault, two compatibility flags independently change
        # which byte means occupied on export and on import.
        write = bool(self.mode == "repeat" and x[3] == "1")
        read = bool(self.mode == "repeat" and x[-4] == "1")
        if self.mode == "other":
            require(len(x) >= 5, "fifth bit missing")
            write = x[4] == "1"
        self.status.write_bytes(bytes([int(hit != write)]))
        byte = self.status.read_bytes()
        require(byte in (b"\x00", b"\x01"), "damaged status file")
        return int(bool(byte[0]) != read)


def trace(tag: str) -> tuple[int, Data]:
    registry = extension.validate()
    report = load(extension.REPORT)
    require(report["registration"] == digest(registry), "changed release")
    rows = [
        parse_json(x)
        for x in (extension.HERE / f"round-{tag}-changes.jsonl").read_text("utf8").splitlines()
    ]
    require(digest(rows) == report["rounds"][tag]["recurrence"]["digest"], "different intervention")
    row = rows[0]
    require((row["round"], row["family"], row["operation"]) == ("E", "turn", "xor"), "wrong source")
    return registry["rounds"][tag]["seed"], row


def prior(sensor: Directory) -> tuple[Original, str]:
    m = original.validate()["trials"]["E"]
    c = next(t for t in cases.courses(m["seed"], m["side"]) if t["family"] == "turn")
    estimates = original.read("E", "trials")
    replies = original.read("E", "responses")
    meta = load(original.REPORT)["trials"]["E"]
    require(
        digest(estimates) == meta["detail"] and digest(replies) == meta["calls"]["digest"],
        "wrong acquisition",
    )
    index = next(i for i, r in enumerate(estimates) if r["family"] == "turn")
    first = sum(r["agent"]["billed"] for r in estimates[:index])
    tape = Tape(saved=replies[first : first + 1])
    owner = Original()
    for brief, wave in zip(c["waves"], estimates[index]["agent"]["waves"], strict=True):
        decision = recorded_work(owner, brief, sensor.observe, provider=tape)["decision"]
        require(decision["tip"] == wave["tip"], "different physical training")
    require(
        tape.report()["calls"] == 1 and owner.version == estimates[index]["link"]["source"],
        "source not replayed",
    )
    return owner, c["waves"][0]["work"]["present"]["criterion"]


def run(tag: str = "G") -> Data:
    seed, expected = trace(tag)
    with TemporaryDirectory(prefix="independent-cache-") as name:
        folder = Path(name)
        sensor = Directory(folder)
        base, key = prior(sensor)
        trained = Agent.resume_original(base.export())
        rng = Random(f"exposure.{seed}")
        first = project(rng, key, funded=False, count=48)
        for q in first["work"]["queue"]:
            q["goal"]["at_least"] = 8
        again = project(rng, key, funded=True, calls=0, count=12)
        checkpoint = folder / "session.json"
        for mode, b in (("repeat", first), ("stable", again)):
            sensor.mode = mode
            r = work(trained, b, sensor.observe)["decision"]
            require(not r["requested"] and r["retired"] == (mode == "repeat"), "unsafe reuse")
            base.commit(base.begin(b, r["receipts"]))
            checkpoint.write_text(encode(trained.export()), "ascii")
            trained = Agent.load(load(checkpoint))
        history = expected["history"]
        require(
            trained.version == base.version == history["prior"]
            and trained.concerns() == history["learned"],
            "lost measurements",
        )
        f = cases.truth("turn", 0)
        panel = pressure(Random(f"pressure.{seed}"), key, f, lambda x: miss(x, "xor"))
        require(digest(panel) == expected["case"], "wrong batch")
        sample = {row["id"]: row["x"] for row in panel["present"]["items"]}
        responses: Data = {}
        restarts = 0
        for arm, before in (("fixed", base), ("learned", trained)):
            for stakes, price in (("low", 1), ("high", 48)):
                brief = {
                    "work": scaled(panel, price),
                    "study": {"budget": 0, "widths": [], "calls": 0, "price": 8},
                }
                k = arm + "_" + stakes
                reference = expected[k]
                selected = reference["first"]
                result: Data = {
                    "check": sample.get(selected),
                    "value": reference["gain"],
                    "worlds": {},
                }
                for world in ("stable", "repeat", "other"):
                    sensor.mode = world
                    owner = deepcopy(before)
                    if isinstance(owner, Agent):
                        r = work(owner, brief, sensor.observe)["decision"]
                    else:
                        session = owner.begin(brief)
                        r = operate(session, sensor.observe)
                        owner.commit(session)
                    a = (r["audit_history"] + [r["audit"]])[0]
                    scores = reference["outcomes"][world]
                    require(
                        a.get("item") == selected
                        and a["net_value"] == reference["gain"]
                        and r["tip"] == scores["tip"]
                        and r["total"] == scores["cost"]
                        and r["delivery"] == expected["proof"]
                        and r["retired"] == scores["retired"],
                        "changed physical decision",
                    )
                    result["worlds"][world] = {
                        "cost": r["total"],
                        "early": r["audit"]["status"] == "withdrawn",
                        "retired": r["retired"],
                        "paid": r["audit_spent"],
                    }
                    if (arm, stakes, world) == ("learned", "high", "repeat"):
                        readings = sum(sensor.measured.values())
                        for j in range(len(r["receipts"]) + 1):
                            prefix = parse_json(encode(r["receipts"][:j]))
                            session = trained.begin(brief, prefix)
                            if j < len(r["history"]):
                                require(
                                    session.decide() == r["history"][j],
                                    "restart changed next observation",
                                )
                            else:
                                require(session.result()["tip"] == r["tip"], "wrong final replay")
                            restarts += 1
                        require(readings == sum(sensor.measured.values()), "restart charged again")
                responses[k] = result
        return {
            "round": tag,
            "task": "E/turn",
            "source": trained.version,
            "learned": history["learned"],
            "receipt": expected["proof"]["readings"],
            "same_observation": sample[expected["proof"]["readings"][0][0]],
            "physical_readings": dict(sensor.measured),
            "file_restarts": 2,
            "prefix_checks": restarts,
            "comparisons": responses,
        }


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--round", choices=extension.ROUNDS, default="G")
    p.add_argument("--json", action="store_true")
    args = p.parse_args()
    result = run(args.round)
    if args.json:
        print(encode(result))
        return
    print("离线文件实验", args.round, "· 重放 1 份桌面模型回执")
    print("目录内已有 1011 和 1100。写入和读取状态时，两处兼容开关可能各自颠倒含义。")
    print("本题实测", result["same_observation"], "已足够交付。")
    for e in result["learned"]:
        print("从错误记录归纳", encode(e["residual"]), "· 拟合", e["train"], "· 独立复核", e["review"])
    for k, name in (
        ("fixed_high", "原策略，高价"),
        ("learned_low", "新策略，原价"),
        ("learned_high", "新策略，高价"),
    ):
        q = result["comparisons"][k]
        print(
            name,
            "·",
            ("加查 " + q["check"] if q["check"] else "停止"),
            "· 三种实际费用",
            *[q["worlds"][v]["cost"] for v in ("stable", "repeat", "other")],
        )
    print("三列费用依次对应稳定、原变化再次发生、另一种变化。")
    print(
        "实际读写",
        sum(result["physical_readings"].values()),
        "次，文件恢复",
        result["file_restarts"],
        "次，回执切点复核",
        result["prefix_checks"],
        "次。",
    )


if __name__ == "__main__":
    main()
