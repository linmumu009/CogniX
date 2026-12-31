"""Evaluator only. A second client reads different documents with the actual JS parser."""
from __future__ import annotations
from discovery.record import digest, encode
from responsibility.lab import Change, worker
from .archive import library
from .lab import Event, measure
from .clients import PROFILES

HOLDOUT = (
    Event(
        '{\n// local tool settings\n"tools":{"example":{"label":"local"}},"zoom":0,\n}',
        ("zoom",),
        2,
        {"tools": {"example": {"label": "local"}}, "zoom": 2},
        "// local tool settings",
    ),
    Event(
        '\ufeff{\r\n /* 用户设置 */\r\n "mode":"loose", "view":{"prop":"x","size":4},\r\n}\r\n',
        ("view", "size"),
        0,
        {"mode": "loose", "view": {"prop": "x", "size": 0}},
        "/* 用户设置 */",
    ),
    Event(
        '\ufeff{\n // keep this rule\n "features":["one","two"],\n "ui":{"locale":"en"},\n}\n',
        ("ui", "locale"),
        "en",
        {"features": ["one", "two"], "ui": {"locale": "en"}},
        "// keep this rule",
        True,
    ),
    Event(
        '{"slots":[false,null,true],"ui":{"dense":false}}\n',
        ("ui", "dense"),
        False,
        {"slots": [False, None, True], "ui": {"dense": False}},
        "",
        True,
    ),
    Event(
        '\ufeff{\n // preferences\n "plugins":["preview"],\n}\n',
        ("layout", "panel"),
        "left",
        {"plugins": ["preview"], "layout": {"panel": "left"}},
        "// preferences",
    ),
)


def evaluate(module, engine=None):
    """The code returning an edit is gone before the independent parser runs."""
    out = measure(module, HOLDOUT, False, engine)
    sources = library()
    jobs = []
    missing = []
    for i, (e, r) in enumerate(zip(HOLDOUT, out, strict=True)):
        if "value" not in r:
            missing.append(i)
            continue
        payload = [r["value"]["after"], e.text, e.target, e.note, e.noop, r["value"]["wrote"]]
        jobs.append(
            (
                0,
                "const [after,before,goal,note,noop,wrote]=JSON.parse("
                + encode(encode(payload))
                + ");\n"
                + r"""
const lib=load('main.js'),errors=[];
const marker=s=>s.charCodeAt(0)===65279;
const parsed=lib.parse(after.replace(/^\uFEFF/,''),errors,{allowTrailingComma:true});
let comments=[];
lib.visit(after.replace(/^\uFEFF/,''),{onComment(i,n){comments.push(after.replace(/^\uFEFF/,'').slice(i,i+n));}},{allowTrailingComma:true});
return JSON.stringify({ok:!errors.length&&same(parsed,goal),note:!note||comments.filter(x=>x===note).length===1,
  marker:marker(after)===marker(before),sameFile:!noop||before===after,quiet:!noop||!wrote});""",
            )
        )
    observe = engine.observe if engine else worker
    checked = observe(Change("external caller", sources, sources, {}), jobs)
    rows = [r["value"] for r in checked if "value" in r]
    good = []
    for notes, bom, level in PROFILES:
        good.append(
            len(rows) == len(HOLDOUT)
            and all(
                r["ok"]
                and (r["note"] or not notes)
                and (r["marker"] or not bom)
                and (r["sameFile"] or level == "free")
                and (r["quiet"] or level != "quiet")
                for r in rows
            )
        )
    return {"pass": good, "validation": checked, "missing": missing, "raw": digest(out)}
