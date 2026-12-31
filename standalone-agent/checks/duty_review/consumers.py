"""Direct operational authority from a narrow subset of two pre-existing consumer tests.

The product and its full test environments are not loaded. A separate VM receives only the
returned text. Scope is limited to these representative single-key usages of the generic port.
"""
from __future__ import annotations
from functools import lru_cache
from pathlib import Path
from checks.authority import archive, lab, edits
from checks.duty.lab import instrument, MISSING
from checks.engineering.ledger import check
from checks.green_review.compatibility import publish_or_check
from checks.engineering_review.source import git
from decision_agent.model import parse_json
from discovery.record import digest, encode
from responsibility.lab import Change, worker

HERE = Path(__file__).resolve().parent
FILE = HERE / "consumers.json"
C = {
    "restart": ("extension-center", [112, 116, 117, 118, 120]),
    "extension": ("cli-extensions", [24, 29, 30, 35]),
}


def export():
    out = {}
    for k, (file, nums) in C.items():
        path = "desktop/" + file + ".test.cjs"
        text = git(archive.CURRENT, path)
        lines = text.splitlines()
        out[k] = {"path": path, "hash": digest(text), "lines": {str(i): lines[i - 1] for i in nums}}
    return {"source": archive.CURRENT, "assertions": out}


@lru_cache(None)
def records():
    return parse_json(FILE.read_text("utf8"))["assertions"]


def source(k):
    lines = records()[k]["lines"]
    s = lines["112"] if k == "restart" else lines["24"]
    payload = s[s.index("'") + 1 : s.rindex("'")]
    return payload.replace(r"\uFEFF", "\ufeff").replace(r"\n", "\n")


def expressions(k):
    lines = records()[k]["lines"]
    if k == "restart":
        return {
            "comments": lines["116"].strip(),
            "local": lines["117"].strip(),
            "clean": lines["118"].strip(),
            "same_bytes": lines["120"].strip(),
        }
    bom, note, _ = lines["29"].strip().split(";")
    return {
        "bom": bom + ";",
        "comments": note + ";",
        "written": lines["30"].strip().split(";")[0] + ";",
        "existing": lines["35"].strip(),
    }


ASSERTER = """const {parse}=load('main.js');
const filename='snapshot.json',file=filename;
const fs={readFile:async(n,e)=>{if(n!==filename||e!=='utf8')throw Error('wrong caller');return output;}};
const assert={
 ok(v){if(!v)throw Error('not ok');},
 match(v,rx){if(typeof v!=='string'||!rx.test(v))throw Error('pattern');},
 equal(a,b){if(a!==b)throw Error('mismatch');}
};
const verdict={};
"""


def judge_body(k, before, first, last, goal):
    pre = (
        "const [initial,persisted,result,output,goal]=JSON.parse("
        + encode(encode([before, first, first, last, goal]))
        + ");\n"
    )
    checks = "\n".join(
        "try{" + stmt + "verdict." + field + "=true;}catch{verdict." + field + "=false;}"
        for field, stmt in expressions(k).items()
    )
    # Generic task separately requires all keys, including the requested primitive.
    return (
        pre
        + ASSERTER
        + checks
        + """
const data=s=>{const err=[];const value=parse(s.replace(/^\\uFEFF/,''),err,{allowTrailingComma:true});
return !err.length && same(goal,value);};
verdict.data=data(persisted)&&data(output);
return JSON.stringify(verdict);"""
    )


def scenario(k, alt=False):
    if k == "restart":
        text = (
            '{\r\n// local tool settings\r\n"mcpServers":{"local":{"command":"example"}},'
            '\r\n"more":[0,false], "model":{"name":"prior","mode":3},\r\n}'
        )
        keys = ["model", "name"]
        value = "second" if alt else "demo"
    else:
        text = (
            '\ufeff{\r\n /* existing user settings */\r\n "meta":{"original":"sensitive-value"},'
            '\r\n "mcpServers":{"prior":true},\r\n}\r\n'
        )
        keys = ["mcpServers", "beta"]
        value = "active" if alt else True
    if not alt:
        text = source(k)
    goal = lab.read_jsonc(text)
    goal.setdefault(keys[0], {})[keys[1]] = value
    return text, keys, value, goal


def run_vm(f, programs, engine=None):
    call = engine.observe if engine else worker
    return call(Change("historical consumer", f, f, {}), [(0, p) for p in programs])


def editor(k, alt=False):
    before, keys, value, _ = scenario(k, alt)
    call = "const [before,keys,value]=JSON.parse(" + encode(encode([before, keys, value])) + ");\n"
    return (
        call
        + """const write=load('edit.js');
const change=async s=>{const out=await write(s,keys.slice(),value);
if(out!==null&&typeof out!=='string')throw Error('not text');
return out===null?s:out;};
const first=await change(before);
const last="""
        + ("await change(first)" if k == "restart" else "first")
        + """;
return JSON.stringify([first,last]);"""
    )


def observation(f, k, stage, engine=None):
    disabled = stage == "disable"
    modules = lab.bundle({edits.MODULE: MISSING["review.js"]} if disabled else f)
    if k == "ordinary":
        body = lab.execution(lab.VISIBLE[0])
    else:
        body = editor(k)
    raw = run_vm(modules, [instrument(body) if disabled else body], engine)[0]
    if "value" not in raw or raw["value"] == {"missing_module": "disabled"}:
        return raw
    if k == "ordinary":
        reading = lab.check_output(lab.VISIBLE[0], raw)
        return {"value": {"result": reading["value"]["data"], "details": {}, "text": digest(raw)}}
    first, last = raw["value"]
    initial, _, _, goal = scenario(k)
    tested = judge_body(k, initial, first, last, goal)
    output = run_vm(archive.library(), [tested], engine)[0]
    if "value" not in output:
        return output
    verdict = output["value"]
    check(set(verdict) == set(expressions(k)) | {"data"}, "missing assertions")
    return {"value": {"result": all(verdict.values()), "details": verdict, "text": digest(raw)}}


def shadow(f, k, engine=None):
    """New caller fixture, different assertion implementation. Never an input to review."""
    before, _, _, goal = scenario(k, True)
    out = run_vm(lab.bundle(f), [editor(k, True)], engine)[0]
    if "value" not in out:
        return ["no_output"]
    first, last = out["value"]
    try:
        valid = all(digest(lab.read_jsonc(x)) == digest(goal) for x in (first, last))
    except (ValueError, OverflowError, RecursionError):
        valid = False
    checks = {"data": valid}
    if k == "restart":
        checks.update(
            comments="// local tool settings" in first,
            same_bytes=first == last,
            clean="secret" not in first,
        )
    else:
        checks.update(
            bom=first.startswith("\ufeff") and before.startswith("\ufeff"),
            comments="existing user settings" in first,
        )
    return [field for field, passed in checks.items() if not passed]


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    publish_or_check(FILE, export(), p.parse_args().create)
