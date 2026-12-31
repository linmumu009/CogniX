"""No model calls: test actual client wires and a writer interruption with a scripted oracle."""
from __future__ import annotations
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from engineering.bridge import safe
from integrated_agent.controller import MANUAL, Session
from integrated_agent.runtime import Runtime
from integrated_agent.storage import Copy
from .tickets import steps
from .sources import tree


def edits(old, new):
    return [
        dict(file=i, **{"from": 1, "to": len(old[p].splitlines()), "text": new[p]})
        for i, p in enumerate(old, 1)
        if new[p] != old[p]
    ]


class Script:
    def __init__(self, plans):
        self.plans = plans

    def ask(self, key, stage, index, q):
        if not safe(q):
            raise ValueError("unsafe smoke question")
        return dict(reply=dict(plan=self.plans[index]))


def smoke(client):
    for h, opening, cut in [("cdd37e4", False, "between"), ("9c8692a", True, "after")]:
        base, solution = tree(h), tree(h, True)
        p = edits(base, solution)
        if h == "9c8692a":
            # Stay within the line-edit ceiling by transmitting a minimal hunk.
            import difflib

            t = "classes/range.js"
            a, b = base[t].splitlines(), solution[t].splitlines()
            p = [
                dict(
                    file=list(base).index(t) + 1,
                    **{"from": i + 1, "to": j, "text": "\n".join(b[x:y])},
                )
                for tag, i, j, x, y in difflib.SequenceMatcher(
                    None, a, b, autojunk=False
                ).get_opcodes()
                if tag != "equal"
            ]
        commands = [
            dict(op="search", query="function"),
            dict(op="read", files=[p[0]["file"]]),
            dict(op="apply", edits=p, review="contrast"),
            dict(op="status"),
            dict(op="retry" if cut == "between" else "verify"),
        ]
        with TemporaryDirectory() as tmp:
            copy = Copy(Path(tmp), base)
            ticket = steps(h)[-1]
            s = Session(
                copy,
                ticket,
                Runtime(),
                Script(commands),
                "smoke",
                6,
                policy=MANUAL,
                opening=opening,
                cut=cut,
            )
            out = s.play(client)
            print(
                client,
                h,
                out["error"] or "ok",
                out["client"],
                [r["status"] for r in out["actions"]],
                flush=True,
            )
            if out["error"] or copy.current != solution or len(out["calls"]) != len(commands):
                raise ValueError("native preflight failed")


if __name__ == "__main__":
    import sys

    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(smoke, sys.argv[1:] or ["codex", "deepseek", "zcode"]))
