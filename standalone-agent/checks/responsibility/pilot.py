"""Small connector calibration on an unrelated API. Never imported by scored runs."""
from __future__ import annotations
import argparse

from engineering.bridge import Book, connection
from responsibility.proposals import implementation
from responsibility.lab import Lab, Change
from responsibility.agent import Agent
from .sources import HERE

FILE = "timeline.js"
BEFORE = """'use strict';
exports.collect=(entries)=>entries.map(e=>e.id);
"""
NEW = """'use strict';
exports.collect=(entries,options)=>{
  const selected=options?.active ? entries.filter(e=>e.active) : entries;
  return [...new Set(selected.map(e=>e.id))];
};
"""
EXAMPLE = Change(
    "Enable options.active to return only active entries when requested. Otherwise preserve collect's exact output including ordering and multiplicity.",
    {FILE: BEFORE},
    {FILE: NEW},
    {
        "active": "return same(load('timeline.js').collect([{id:1,active:true},{id:2}],{active:true}),[1]);"
    },
)


def pilot() -> None:
    book = Book(
        HERE.parents[1] / "runs" / "responsibility-pilot",
        {"name": "pilot1", "connection": connection(), "call_cap": 4, "token_stop": 28000},
        4,
    )
    turn = 0

    def ask(action, q):
        nonlocal turn
        answer = book.ask("pilot", 0, turn, q)["reply"]
        turn += 1
        print(
            action,
            answer.get("error", "ok"),
            answer.get("total_tokens"),
            list(answer.get("plan", {})),
            flush=True,
        )
        return answer.get("plan", {})

    ask("generate", implementation(EXAMPLE.replace(EXAMPLE.base)))
    result, _ = Agent(EXAMPLE, "discover", ask, Lab()).run()
    for r in result["investigations"]:
        print(
            r["recommend"],
            [(t.get("kind"), s["status"]) for t, s in zip(r["experiments"], r["results"])],
        )
    print(result["outcome"], book.count, book.tokens)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--cognix", action="store_true", required=True)
    parser.parse_args()
    pilot()
