"""Trial of the channel on a disjoint whiteboard change. No results enter the score."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

from comparison.broker import save
from engineering.bridge import Book, connection
from engineering.stage import CLIENTS, Stage, Source
from engineering.runner import Data, run_tests, failures, ROOT
from engineering.workspace import Workspace
from .cases import tickets
from .origins import snapshot


class Demonstration:
    def ask(self, run: str, stage: int, index: int, q: Data) -> Data:
        name = run.split("-")[-1]
        contents = snapshot(name)
        if len(q["input"]) == 1:
            return {"reply": {"plan": {"op": "read"}}}
        if name != "pilot":
            return {"reply": {"end": "stop"}}
        lines = contents["whiteboard.cjs"].splitlines()
        i = next(i for i, s in enumerate(lines) if "points:mark.points" in s)
        edit = {
            "file": 1,
            "from": i + 1,
            "to": i + 1,
            "text": lines[i].replace("points:mark.points", "points:mark.points.map(p=>p.slice())"),
        }
        return {"reply": {"plan": {"op": "apply", "edits": [edit]}}}


def exercise(arm: str, name: str, source: Source, folder: Path | None) -> None:
    key = f"{arm}-{name}"
    t = tickets(name)[0]
    with TemporaryDirectory() as d:
        work = Workspace(Path(d), snapshot(name))
        prompt = work.start(0, t.request, t.quick, t.exposed(), False, 3)
        r = Stage(work, source, key, 3).play(arm)
        grade = failures(run_tests(work.files(), t.private))
        if folder:
            save(folder / (key + ".json"), dict(run=r, events=work.events, failed=grade))
        print(
            key,
            len(prompt),
            r["error"] or "submitted",
            r["client"],
            [e["status"] for e in work.events],
            [a["reply"].get("total_tokens") for a in r["calls"]],
            sorted(grade),
            flush=True,
        )
        if not folder and (
            (name == "pilot" and (r["error"] or grade))
            or (name != "pilot" and r["error"] != "stop")
        ):
            raise ValueError("smoke failed: " + key)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--cognix", action="store_true")
    p.add_argument("--max-calls", type=int, default=0)
    p.add_argument("--client", nargs="+", choices=CLIENTS, default=list(CLIENTS))
    p.add_argument("--large", action="store_true")
    a = p.parse_args()
    source: Source
    folder = None
    if a.cognix:
        if a.large or not 1 <= a.max_calls <= 12:
            p.error("pilot needs --max-calls 1..12, whiteboard only")
        folder = ROOT.parent / "runs" / "engineering-pilot"
        contract = {
            "connection": connection(),
            "call_cap": 12,
            "token_stop": 95000,
            "trial": "whiteboard",
        }
        source = Book(folder, contract, a.max_calls)
    else:
        source = Demonstration()
    jobs = [arm for arm in a.client if not folder or not (folder / (arm + "-pilot.json")).exists()]
    with ThreadPoolExecutor(max_workers=1 if folder else 3) as pool:
        futures = [
            pool.submit(exercise, k, "search" if a.large else "pilot", source, folder) for k in jobs
        ]
        for f in futures:
            f.result()


if __name__ == "__main__":
    main()
