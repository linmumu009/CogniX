"""Old failures and new model contributions are scored on disjoint trials."""

from __future__ import annotations

from typing import Any

from discovery.record import Data, digest
from relations.proposer import Focus

from ..concepts.oracle import require
from ..discovery.performance import Tape, old_cost, structural
from ..discovery.worlds import Law, PRICE
from ..synthesis import novel
from ..transfer_review import far, sequence
from .cases import courses, truth


class Questions:
    """The examiner can veto a leak or a second request. It never supplies a feature."""

    def __init__(self, tape: Tape, law: Law):
        self.tape = tape
        self.law = law
        self.sent = False

    def ask(self, task: str, ticket: str, rows: list[list[Any]]) -> Data:
        require(not self.sent, "no second physical request per environment")
        expected = [[x, self.law(x)] for x in (format(i, "04b") for i in range(16))]
        require(rows == expected, "only the measured shortest table may leave")
        self.sent = True
        return self.tape.ask(task, ticket, rows)


def prior(material: Data) -> Data:
    recovered = []
    for c in novel.courses(material["seed"], material["side"]):
        f = novel.truth(c["kind"], c["symbol"], c["flip"])
        result = novel.arm(c, f, Focus())
        transfer = far.inspect(f, result["waves"][0]["tested"], [])
        require(
            result["exact"] and not result["billed"] and transfer["exact"], "old case not solved"
        )
        recovered.append(
            {
                "family": c["kind"],
                "material": digest(c),
                "cost": result["cost"],
                "method": [r["source"] for r in result["decisions"]],
                "trace": digest(result),
                "far": transfer,
            }
        )
    return {"cases": recovered, "cost": sum(row["cost"] for row in recovered)}


def measure(seed: int, side: int, tape: Tape) -> tuple[Data, list[Data]]:
    rows: list[Data] = []
    jobs = 0
    for i, c in enumerate(courses(seed, side)):
        f = truth(c["family"], side)
        shape = structural(f)
        require(all(shape.values()), "weaker test")
        start = tape.count
        offline = novel.arm(c, f, Focus())
        guarded = Questions(tape, f)
        online = novel.arm(c, f, Focus(guarded))
        require(
            not offline["billed"] and tape.count - start == online["billed"] == int(guarded.sent),
            "mistaken billing",
        )
        answers = tape.entries[start : tape.count]
        if guarded.sent:
            charge = next(r for r in online["decisions"] if r["network_slot"])
            require(
                charge["payload"] == answers[0]["rows"]
                and charge["raw"] == answers[0]["result"]
                and charge["sent"] == 16
                and charge["width"] == 4,
                "wrong short question",
            )
        else:
            require(online == offline, "unpaid divergence")
        for q in (online, offline):
            require(
                q["cost"] == q["gross"] - (q["slots"] - q["billed"]) * PRICE, "unreconciled cost"
            )
        old = cheap = 0
        for b in c["waves"]:
            w = b["work"]
            for t in (w["present"], *w["queue"]):
                x, y = old_cost(t, f)
                old += x
                cheap += y
                jobs += 1
        transfer = far.inspect(f, online["waves"][0]["tested"], answers)
        require(not online["exact"] or transfer["exact"], "failed longer transfer")
        gain = online["exact"] and not offline["exact"]
        link = None
        if gain:
            require(
                guarded.sent
                and charge["source"] == "assisted_scan"
                and answers[0]["result"].get("proposals"),
                "no usable physical advice",
            )
            link = sequence.run(seed, c, f, online["hints"], {"runs": online["waves"]}, i)
        rows.append(
            {
                "family": c["family"],
                "side": side,
                "material": digest(c),
                "shape": shape,
                "agent": online,
                "offline": offline,
                "cheap": cheap,
                "old": old,
                "far": transfer,
                "extra": gain,
                "link": link,
            }
        )
        print(
            "case",
            side,
            c["family"],
            "local",
            offline["exact"],
            "agent",
            online["exact"],
            "billed",
            online["billed"],
            flush=True,
        )
    gains = [r for r in rows if r["extra"]]
    links = [r["link"] for r in gains]
    return {
        "cases": len(rows),
        "calls": tape.report(),
        "jobs": jobs,
        "exact": sum(r["agent"]["exact"] for r in rows),
        "offline": sum(r["offline"]["exact"] for r in rows),
        "novel": len(gains),
        "composed": sum(not r["far"]["direct"] for r in gains),
        "local_cost": sum(r["offline"]["cost"] for r in rows),
        "cost": sum(r["agent"]["cost"] for r in rows),
        "old": sum(r["old"] for r in rows),
        "cheap": sum(r["cheap"] for r in rows),
        "foregone": sum(not r["agent"]["billed"] for r in rows),
        "changed": sum(
            any(d["source"] == "projection" for d in r["agent"]["decisions"])
            and r["agent"]["exact"]
            for r in rows
        ),
        "active": sum(
            not x["low"]["changed_active"]["probes"] and x["high"]["changed_active"]["found"]
            for x in links
        ),
        "stable_retired": sum(x["high"]["stable_active"]["retired"] for x in links),
        "recovered": sum(x["relearn"]["large"]["verified"] for x in links),
        "linked_costs": {
            k: sum(x["high"][k]["cost"] for x in links)
            for k in ("changed_active", "changed_passive", "stable_active", "stable_passive")
        },
    }, rows
