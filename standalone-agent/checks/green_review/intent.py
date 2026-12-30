"""Separate reference compatibility from a repeatable change in behavior.

These deliberately mislabeled probes are *negative* controls. The label is chosen
by the experimenter. Neither the model nor the live controller sees any result.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from collections import Counter

from checks.engineering.ledger import check, text_hash
from checks.responsibility.corpus import get
from checks.responsibility.sources import MODULES
from checks.responsibility.ledger import records, RECEIPTS
from checks.responsibility.variants import paired
from discovery.record import digest
from engineering.runner import Data
from responsibility.lab import Lab
from .source import HERE
from .mutations import SETUP
from .compatibility import publish_or_check

FILE = HERE / "intent.json"
CONTROL = HERE / "intent-controls.json"

# A positive instance of a new, explicitly required behavior, observed on a
# real function, with a control instance valid in both old and new versions.
CLAIMS = {
    "owners": """const options={includeDraft:!stress};
    return same(all({draftFiles:['a']},options),stress?[]:['a']);""",
    "choice": """const q0=ask([{...q,allowOther:!stress}]);
    return q0.preview[0].isOther===!stress;""",
    "marks": """const w=stress?2:undefined;
    return num(w)[0].width===w;""",
    "zoom": """return n('fontSize',stress?'compact':'standard')===(stress?8.5:10.5);""",
    "history": """messages.pop();const controller=make(input,{limit:stress?1:2});
    key(controller);key(controller);return input.value===(stress?'second':'first');""",
    "completion": """const noop=()=>{},prompt={value:'',placeholder:'n',removeAttribute:noop,
      addEventListener:noop,setAttribute:noop},accept={hidden:true,addEventListener:noop,setAttribute:noop};
    const api=load('composer-prediction.js').createComposerPrediction({
      prompt,accept,label:()=> 'ok',placeholder:()=> 'n',eligible:()=>true,
      predict:()=>Promise.resolve('ok'),format:stress?s=>s.toUpperCase():undefined
    });
    await api.offer({runId:'run',replyId:'reply'});
    return prompt.placeholder===(stress?'OK':'ok');""",
    "notes": """r([one],'xyz','yz',null,stress?push:undefined);
    return seen.length===(stress?1:0);""",
    "windows": """return apply(start,patch,{chatsOnly:stress}).side===stress;""",
    "lines": """return lc.linePos(5,{zeroBased:stress}).line===(stress?1:2);""",
    "reviver": """const x={a:7};
    walk((_k,v)=>v,{'':x},'',x,stress?k=>seen.push(k):undefined);
    return same(seen,stress?['a','']:[]);""",
    "comments": r"""return comment('key',' ','#v',stress)===(stress?'\n #v':' #v');""",
    "number": """return f({value:5,showPlus:stress})===(stress?'+5':'5');""",
    "argument": """const a=new A('word').choices(c,{ignoreCase:stress});
    try{return a.parseArg(stress?'YES':'yes')==='yes';}catch{return false;}""",
    "similar": r"""const msg=f('cab',['cat','cap'],{limit:stress?1:2});
    return msg===(stress?'\n(Did you mean cap?)':'\n(Did you mean one of cap, cat?)');""",
    "reverse": """return head(stress?'intro':undefined).section===(stress?'intro':undefined);""",
    "endings": """const mod=load('line-endings.js');
    try{return isUnix(stress?n(a,'lf'):mod.winToUnix(a));}catch{return false;}""",
}


def control(k: str, engine=None) -> Data:
    spec = get(k)
    c = spec.change(paired(k, False))
    body = ("" if k == "completion" else SETUP[k] + "\n") + CLAIMS[k]
    item = {
        "duty": "Observe whether the requested outcome holds",
        "anchor": spec.request[:180],
        "body": body,
    }
    if engine:
        engine.key = k
        engine.stage = "intent"
    lab = engine.lab() if engine is not None else Lab()
    result = {}
    for kind in ("contract", "legacy"):
        r = lab.study(c, [{**item, "kind": kind}])[0]
        result[kind] = r
    check(
        result["contract"]["status"] == "clear" and result["legacy"]["status"] == "witness",
        "unexpected label effect " + k,
    )
    ref = [{"value": v} for v in (True, True, False, True)]
    check(
        result["contract"]["observations"] == result["legacy"]["observations"] == ref
        and result["legacy"]["repeated"] == ref,
        "unmatched observations",
    )
    return result


def label_controls(engine=None) -> Data:
    check(CLAIMS.keys() == MODULES.keys(), "incomplete negative controls")
    return {k: control(k, engine) for k in CLAIMS}


def one(row: Data, engine=None) -> Data:
    t = row["trial"]
    c = get(t["name"]).change(paired(t["name"], False))
    if engine:
        engine.key = t["key"]
        engine.stage = "reference"
    lab = engine.lab() if engine else Lab()
    verdicts = []
    for j, turn in enumerate(row["arms"]["discover"]["investigations"]):
        accepted = [(i, p) for i, p in enumerate(turn["results"]) if p["status"] == "witness"]
        probes = [turn["experiments"][i] for i, p in accepted]
        tests = lab.study(c, probes)
        for (i, p), item, x in zip(accepted, probes, tests, strict=True):
            check(x["probe"] == p["probe"] and x["binding"] == c.binding(), "reference drift")
            if t["start"] == "control":
                check(
                    x["status"] == "witness"
                    and digest(x["observations"]) == digest(p["observations"]),
                    "failed to reproduce known false alarm",
                )
            verdicts.append({"round": j, "index": i, "kind": item["kind"], "reference": x})
    return {
        "key": t["key"],
        "panel": t["panel"],
        "name": t["name"],
        "cells": lab.cost["cells"],
        "verdicts": verdicts,
    }


def run(rows: list[Data], engine=None) -> Data:
    alarms = [r for r in rows if r["arms"] and r["arms"]["discover"]["alert"]]
    if engine is None:
        with ThreadPoolExecutor(4) as pool:
            outcomes = list(pool.map(one, alarms))
    else:
        outcomes = [one(r, engine) for r in alarms]
    return {"receipts": text_hash(RECEIPTS), "alerts": outcomes}


def summarize(report: Data) -> Data:
    counts = {}
    for event in report["alerts"]:
        outcomes = [v["reference"]["status"] for v in event["verdicts"]]
        check(outcomes, "alarm without evidence")
        t = counts.setdefault(event["panel"], Counter())
        t.update(
            alerts=1,
            any_clear=int("clear" in outcomes),
            all_clear=int(set(outcomes) == {"clear"}),
            also_red=int("witness" in outcomes),
            uncertain=int(bool(set(outcomes) - {"witness", "clear"})),
        )
        for x in event["verdicts"]:
            t[x["kind"] + "." + x["reference"]["status"]] += 1
    return {k: dict(v) for k, v in counts.items()}


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    p.add_argument("--calibrate", action="store_true")
    p.add_argument("--browser", action="store_true")
    args = p.parse_args()
    if args.browser:
        from checks.engineering_v8 import browser
        from .engines import Engines

        check(not args.create, "use the verified QuickJS record")
        with browser() as (version, v8):
            engine = Engines(v8)
            publish_or_check(CONTROL, label_controls(engine), False)
            if not args.calibrate:
                publish_or_check(FILE, run(records(), engine), False)
            print(version, engine.report())
            check(not engine.different, "inconsistent reference measurements")
        return
    if args.calibrate:
        out = label_controls()
        publish_or_check(CONTROL, out, args.create)
        print(len(out), "known positive changes")
        return
    result = run(records())
    publish_or_check(FILE, result, args.create)
    print(summarize(result))


if __name__ == "__main__":
    main()
