"""Post-score interventions. Deliberately isolated from all official scores and call paths.

Split joint conditions, perturb the measurement, and check an ungraded copy/alias risk.
Every one-line correction in this module is analyst-supplied, never an agent success.
"""
from __future__ import annotations

import argparse
from checks.engineering.ledger import check, text_hash
from checks.responsibility.ledger import RECEIPTS, records
from checks.responsibility.grading import GRADES, judge
from checks.responsibility.corpus import get
from checks.responsibility.variants import paired
from discovery.record import digest
from engineering.runner import run_tests, failures
from engineering.workspace import revision
from responsibility.lab import Lab
from .source import HERE
from .independent import reconstruct
from .compatibility import publish_or_check
from .portability import additions
from . import repository

FILE = HERE / "diagnosis.json"

# Split exactly the conjuncts from the frozen hidden tests, preserving the setup.
PARTS = {
    "comments": ("false", ("ordinary_false", "numeric_1")),
    "number": ("strict", ("numeric_1", "string_value", "format")),
    "argument": ("unicode", ("accent", "numeric_1")),
}


def split(k):
    name, labels = PARTS[k]
    s = get(k).hidden[name]
    before, end = s.rsplit("\nreturn ", 1)
    parts = end.removesuffix(";").split("&&")
    return {
        label: before + "\nreturn " + piece + ";"
        for label, piece in zip(labels, parts, strict=True)
    }


def exact_boolean(k, files):
    name = next(iter(files))
    code = files[name]
    before, after = {
        "argument": ("!!(options && options.ignoreCase)", "options?.ignoreCase === true"),
        "comments": ("ownLine ||", "ownLine === true ||"),
        "number": ("showPlus &&", "showPlus === true &&"),
    }[k]
    check(code.count(before) == 1, "unexpected flag test")
    return {**files, name: code.replace(before, after)}


def recorded(r, round_number, index):
    turn = r["arms"]["discover"]["investigations"][round_number]
    return turn["experiments"][index], turn["results"][index]


def revise(body, source, target):
    check(body.count(source) == 1, "different probe")
    return body.replace(source, target)


def instrument(key, body):
    if key == "g003":
        # The line immediately before a no-newline marker must follow the
        # requested composition (LF first, then CRLF) even in the second patch.
        return revise(body, r"L(cr[1]),['-p\r','+q\r'", r"L(cr[1]),['-p\r','+q'")
    if key == "g023":
        # Two different 'drop' keys occur under the list and Map.
        return revise(body, "'list',objKey,'keep'", "'list','drop','keep',objKey")
    if key == "g034":
        # Compare only the inherited positions. A callback is deliberately new.
        return revise(
            body, "return {starts: out.map(n=>n.start), seen};", "return out.map(n=>n.start);"
        )
    if key == "g068":
        # Retain the hook and iterator but don't reorder the native result.
        return revise(body, "return arr.reverse();", "return arr;")
    if key == "g110":
        # Holes were deliberately made illegal. Compare invalid order messages
        # separately from the newly required rejection.
        return revise(
            body, "quizHole:msg(()=>q.validateRound({order:Array(1),answers:[]},questions)),", ""
        )
    if key == "g098":
        # Both hand-written deltas omitted the required empty list.
        return revise(body, "change:{set:{title:'new'}}", "change:{set:{title:'new'},unset:[]}")
    raise ValueError(key)


WINDOWS = """const {diff,apply,rebase}=load('conversation-sync.js');
const orig={modelDefaults:{m:'base'},chats:[{id:'c',messages:[],title:'v0'}]};
const change=diff(orig,{...orig,chats:[{...orig.chats[0],title:'v1'}]});
const result=SELECT;
if(result.chats[0].title!=='v1'||result.modelDefaults.m!=='base')return false;
result.modelDefaults.m='edited';
return orig.modelDefaults.m==='base';"""
CHECK_COPY = {
    key: WINDOWS.replace("SELECT", fn)
    for key, fn in {
        "normal": "apply(orig,change,{})",
        "chats_only": "apply(orig,change,{chatsOnly:true})",
        "rebase": "rebase(orig,change,new Map(),{chatsOnly:true})",
    }.items()
}

CORROBORATE = {
    "g003": r"""const {normalize,unixToWin,winToUnix}=load('line-endings.js');
    const v=[{hunks:[{lines:['-p','+q\r','\\ No newline at end of file']}]}];
    const composed=unixToWin(winToUnix(v));
    return composed[0].hunks[0].lines[1]==='+q'&&same(normalize(v,'crlf'),composed);""",
    "g023": """const {applyReviver:f}=load('applyReviver.js'),log=[],key={};
    const x={list:[1,{drop:2}],map:new Map([[key,{drop:1,keep:2}]]),set:new Set([7])};
    f((k,v)=>{log.push(['call',k]);return k==='drop'?undefined:v;},{'':x},'',x,k=>log.push(['visit',k]));
    return log.length===22&&log.filter(([op,k])=>op==='visit'&&k==='drop').length===2&&
       log.every(([op,k],i)=>i%2?op==='call'&&log[i-1][1]===k:op==='visit');""",
    "g034": """const {reanchor:r}=load('page-edits.js'),seen=[];
    const input=[0,1].map(start=>({start,quote:'a'}));
    const output=r(input,'aa','aaa',null,n=>seen.push(n));
    return output.every(n=>n.start===null)&&seen.length===2&&seen[0]===input[0]&&seen[1]===input[1];""",
    "g068": """const {applyReviver:f}=load('applyReviver.js'),order=[];
    const x=new Map([['a',1],['b',2],['c',3]]);
    f((k,v)=>{order.push(k);return v;},{'':x},'',x);
    return same(order,['a','b','c','']);""",
    "g110": """const {validateRound}=load('quiz-model.js');
    return rejects(()=>validateRound({order:Array(1),answers:[]},[{options:['A','B']}]));""",
}


class Followup:
    def __init__(self, engine=None):
        self.engine = engine
        self.lab = engine.lab() if engine else Lab()
        self.tests = engine.cases if engine else run_tests

    def at(self, key):
        if self.engine:
            self.engine.stage = "followup"
            self.engine.key = key

    def flags(self, row):
        t = row["trial"]
        self.at(t["key"])
        k = t["name"]
        versions = reconstruct(row)
        cells = {}
        for arm, f in versions.items():
            values = self.tests(f, split(k))
            check(failures(values) == {"numeric_1": "mismatch"}, "more than a flag failure")
            cells[arm] = values
        candidate = exact_boolean(k, versions["initial"])
        changed = judge(k, candidate, self.tests)
        check(
            changed["pass"] and not failures(self.tests(candidate, additions(k))),
            "intervention insufficient",
        )
        old = repository.evaluate(k, candidate)
        check(not repository.failures(old), "repository failure")
        if self.engine:
            self.engine.original(k, candidate, old)
        return {"name": k, "components": cells, "analyst_change": changed, "prior": old}

    def measurement(self, r, j, i):
        key = r["trial"]["key"]
        self.at(key)
        name = r["trial"]["name"]
        raw, observed = recorded(r, j, i)
        new = {**raw, "body": instrument(key, raw["body"])}
        t = get(name)
        copies = reconstruct(r)
        subjects = {"initial": copies["initial"], "reference": paired(name, False)}
        if key in ("g034", "g098"):
            subjects["reading"] = copies["reading"]
        result = {}
        for label, f in subjects.items():
            c = t.change(f)
            a, b = self.lab.study(c, [raw, new])
            if label == "initial":
                check(
                    a["status"] == observed["status"]
                    and digest(a["observations"]) == digest(observed["observations"]),
                    "archived observation drift",
                )
            expected = "witness" if label == "initial" and key in ("g034", "g098") else "clear"
            check(b["status"] == expected, "unexpected ablation " + key)
            extra = self.tests(f, {"separate": CORROBORATE[key]} if key != "g098" else CHECK_COPY)
            result[label] = {
                "revision": revision(f),
                "original": a,
                "modified": b,
                "separate": extra,
            }
        return {"key": key, "turn": j, "slot": i, "body": new["body"], "tests": result}

    def run(self, rows):
        entries = {r["trial"]["key"]: r for r in rows}
        flags = {
            key: self.flags(r)
            for key, r in entries.items()
            if r["trial"]["panel"] == "fresh" and r["trial"]["name"] in PARTS
        }
        experiments = [
            self.measurement(entries[k], j, i)
            for k, j, i in (
                ("g003", 1, 0),
                ("g023", 0, 0),
                ("g034", 0, 1),
                ("g068", 0, 0),
                ("g110", 0, 0),
                ("g098", 0, 0),
                ("g098", 1, 0),
            )
        ]
        windows = {}
        for k, r in entries.items():
            if r["trial"]["name"] != "windows":
                continue
            self.at(k)
            windows[k] = {arm: self.tests(f, CHECK_COPY) for arm, f in reconstruct(r).items()}
        return {
            "receipts": text_hash(RECEIPTS),
            "grades": text_hash(GRADES),
            "strict_flags": flags,
            "measurements": experiments,
            "ownership": windows,
        }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--create", action="store_true")
    parser.add_argument("--browser", action="store_true")
    a = parser.parse_args()
    if a.browser:
        from checks.engineering_v8 import browser
        from .engines import Engines

        check(not a.create, "compare only")
        with browser() as (version, v8):
            engine = Engines(v8)
            out = Followup(engine).run(records())
            print(version, engine.report())
            check(not engine.different, "different follow-up observations")
    else:
        out = Followup().run(records())
    publish_or_check(FILE, out, a.create)
    print("individual clauses", len(out["strict_flags"]), "instruments", len(out["measurements"]))
    for event in out["measurements"]:
        print(
            event["key"],
            {
                k: (e["original"]["status"], e["modified"]["status"], e["separate"])
                for k, e in event["tests"].items()
            },
        )


if __name__ == "__main__":
    main()
