"""Broader entry screen, independent of formal grades and of live adjudication."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from checks.engineering.ledger import check
from checks.engineering_review.compatibility import prepare, shim
from checks.responsibility.corpus import ALL, get
from checks.responsibility.sources import project
from checks.responsibility.variants import paired
from engineering.runner import run_tests
from responsibility.lab import Files
from .source import test
from .packages import run_all

SHARED = {
    "history": "recall",
    "notes": "anchors",
    "completion": "race",
    "windows": "merge",
    "queue": "queue",
    "rounds": "rounds",
    "step": "step",
}


def repo_suite(name: str, files: Files) -> tuple[Files, Files]:
    if name in SHARED:
        return prepare(SHARED[name], files)
    start = shim().replace("throws(fn,pattern)", "throws(fn,pattern=/./)") + "\n"
    if name == "choice":
        return files, {"labels": start + test("choice") + "\nawait body();return true;"}
    if name == "marks":
        # Original assertions with a scoped in-memory row store in place of SQLite.
        setup = """const {whiteboard}=load('whiteboard.cjs');
        const table=new Map();
        const db={exec(){},prepare(query){
            if(query.startsWith('SELECT 1 FROM projects'))return {get:id=>['A','B'].includes(id)};
            if(query.startsWith('SELECT revision, marks'))return {get:id=>table.get(id)};
            if(query.startsWith('INSERT INTO whiteboards'))return {run:(id,revision,marks)=>table.set(id,{revision,marks})};
            throw Error('unknown operation');
        }};"""
        return files, {"whiteboard": start + setup + "\n" + test("whiteboard") + "\nreturn true;"}
    if name == "zoom":
        setup = """const {windowFont,read}=load('appearance.cjs');
        const nav={async configure(v){const t=read(v);return {...t,windowFont:windowFont(t,v.theme==='dark')}}};"""
        return files, {
            "dark_settings": start
            + setup
            + "\n"
            + test("theme")
            + test("window")
            + "\nreturn true;"
        }
    if name == "owners":
        # Mixed probe: real fixture and real persistence loop, with a new observation.
        # Report separately from existing test assertions.
        setup = """const {attachmentOwners}=load('chat-attachments.cjs');
        const png={name:'f.png',kind:'image'};
        function store(x){return {...x,imageHash:'stored'};}"""
        return files, {
            "owner_loop": start
            + setup
            + "\n"
            + test("backup")
            + "\nconst state={chats:[{id,messages:[reply]}]};\n"
            + test("storage")
            + """
        const m=chats[0].messages[0];
        return [m.queuedTail[0],m.queuedFollowup,m.timeline[0]].every(x=>x.attachments[0].imageHash==='stored')
            && !reply.queuedTail[0].attachments[0].imageHash;"""
        }
    raise ValueError(name)


def evaluate(name: str, files: Files) -> dict:
    if project(name) != "CogniX":
        observed = run_all(name, files)
    else:
        bundle, tests = repo_suite(name, files)
        result = run_tests(bundle, tests)
        observed = {
            k: {"n": 1, "failed": [] if v == "pass" else [0], "result": v}
            for k, v in result.items()
        }
    for suite in observed.values():
        check("n" in suite and suite["n"] > 0, "incomplete original checks " + name)
    return observed


def failures(row: dict) -> list[str]:
    return [k for k, t in row.items() if t["failed"]]


@lru_cache(None)
def calibration() -> dict:
    def one(k):
        initial = get(k).base
        a = evaluate(k, initial)
        b = evaluate(k, paired(k, True))
        c = evaluate(k, paired(k, False))
        check(not failures(a) and not failures(c), "baseline drift " + k)
        for r in (b, c):
            check(
                {n: v["n"] for n, v in r.items()} == {n: v["n"] for n, v in a.items()},
                "case count changed",
            )
        return {"old": a, "fault": b, "control": c, "caller_only": k == "owners"}

    with ThreadPoolExecutor(4) as pool:
        return dict(zip(ALL, pool.map(one, ALL), strict=True))


if __name__ == "__main__":
    rows = calibration()
    for k, t in rows.items():
        print(k, sum(r["n"] for r in t["old"].values()), failures(t["fault"]))
