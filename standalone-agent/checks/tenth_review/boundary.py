"""Exploratory disjoint boundary cases, after the formal blind experiment. No extra proposals."""
from __future__ import annotations
from itertools import product
from checks.engineering.ledger import check
from checks.tenth.reserve import inputs
from checks.tenth.sources import IDS
from checks.tenth.tickets import CASES
from discovery.record import encode
from integrated_agent.runtime import probe
from premise_agent.domain import accepts

# Some contracts need a different observer. These three adapters exercise observable
# behavior intentionally left out of the first template (e.g. aliasing in a clone).
CUSTOM = {
    "5c8f6e6": """
const once=load('source/once.js').default;
const token=x.token==="empty"?"":x.token==="nan"?NaN:x.token==="symbol"?Symbol('a'):x.token==="obj"?{}:x.token==="false"?false:undefined;
let n=0, trace=[];
function body(a,b,c){ n++; if(x.throws) throw token; return token; }
const f=once(x.arity===0?function(){return body()}:body);
for(let i=0;i<4;i++){
 try{trace.push(Object.is(f.call({i},0,1,2),token)?"same":"other")}
 catch(e){trace.push(Object.is(e,token)?"threw same":"threw other")}
}
return {calls:n,arity:f.length,trace};
""",
    "f6fd605": """
const s=Symbol('shared'), t=Symbol('shared'), child={size:3}, root=x.array?[]:{};
root.normal=child;
root[s]=child;
root[t]=x.cycle?root:child;
const nested=x.kind==="self"?root:x.kind==="object"?{outer:root,other:child}:[root,child];
const originalSymbols=Object.getOwnPropertySymbols;
if(x.unavailable) Object.getOwnPropertySymbols=undefined;
let result;
try { result=load('source/clone.js').default(nested); }
finally { Object.getOwnPropertySymbols=originalSymbols; }
const r=x.kind==="self"?result:x.kind==="object"?result.outer:result[0];
return {separate:r!==root && r.normal!==child,normal:r.normal.size,
 count:originalSymbols(r).length, first:r[s]===r.normal, second:r[t]===(x.cycle?r:r.normal),
 other:x.kind==="self"||r.normal===(x.kind==="object"?result.other:result[1])};
""",
    "2e7ffcc": """
const q=load('src/quantile.js'), k=x.k==="bad"?"?":x.k;
const values=[12,4,9,5,18,20,3,16];
if(x.mode==="quantileSorted"){
  const a=values.slice().sort((a,b)=>a-b).map(z=>({z}));
  let calls=0;
  const answer=q.quantileSorted(a,k,v=>{calls++;return v.z});
  return {answer,calls};
}
const select=load('src/quickselect.js').default;
const a=values.slice(), before=values.slice();
const dir=x.mode==="desc"?-1:1;
const lo=1.7,hi=6.8;
const result=select(a,k,lo,hi,(u,v)=>dir*(u-v));
const i=Math.floor(k),pick=i>=1&&i<=6?a[i]:null;
return {same:a===result,pick,unchanged:a.every((v,j)=>v===before[j]),
 outer:[a[0],a[7]],all:a.slice().sort((u,v)=>u-v)};
""",
}


def examples():
    y = (True, False)
    yield "bea6028", [
        (f"8.3.2-{v}", name, b)
        for (v, name), b in product(
            [
                ("a.12.0", "a.12"),
                ("a.12.15.1", "a.12"),
                ("a.12.5.final", "a.12"),
                ("a.12.foo.66", "a.12"),
                ("a.123.dev", "a.12"),
                ("a.12", "a.12"),
                ("21.rc.4", "21.rc"),
                ("f.g.2.3.4", "f.g.2.3"),
                ("long.dev.rc.0", "long.dev"),
                ("canary-9.0.next.4", "canary-9.0.next"),
                ("AB.c.9", "ab.c"),
                ("preview.0", "preview"),
            ],
            (0, 1),
        )
    ]
    yield "9c8692a", list(
        product(
            ["~12.9.X", "~12.*", "~12.9.*", "~> 12.9", "~12.9.0", "~12.9.0-rc.5"],
            ["12.9.0-0", "12.10.0-beta.1"],
            y,
        )
    )
    yield "a7ab13a", list(
        product(
            [
                "v09 / release-11.8-dev.12+train.4",
                "v8.2.1.7-nightly.22",
                "pkg-4.5.6+rev.42.19",
                "x9.8.7-alpha.2 / v14+sha.123",
                "v10.2-rc.2.3.4+nightly.14.zip",
                "v2-1.0.0-beta.4",
            ],
            y,
            y,
        )
    )
    yield "5f3ca13", [
        (a, b, k)
        for (a, b), k in product(
            [
                ("^0.3.7-next.9", "^0.3.7-next.3"),
                ("^0.3.7-next.3", "^0.3.7-next.9"),
                (">=3.4.5-a.20", ">=3.4.5-a.5"),
                (">=3.4.5-a.20", ">3.4.5-a.20"),
                ("<=1.4.9-dev.5", "<=1.4.9-dev.9"),
                ("<=1.4.9-dev.5", "<1.4.9-dev.5"),
                ("<=1.4.8-dev.5", "<=1.4.9-dev.9"),
                ("^3.5.1-rc.1", "^3.5.0"),
                (">=2.3.0-x.4 <2.3.0", ">=2.3.0-x.4 <2.4.0"),
                ("1.9.1-rc.4", "^1.9.1-rc.3"),
                ("~3.4.0-9", "~3.4.0-1"),
                ("^8.3.1 || ^9.0.2", "^8 || ^9"),
            ],
            y,
        )
    ]
    yield "bec0354", list(
        product(
            [
                [-20, -9, -1, 1.5, 14],
                [0, 2, 9],
                [-3, 3, 3, 4, 5],
                [],
                [-6, 0, 8],
                [0.25, 1.75, 2.5],
            ],
            [[-5, 5], [0, 3]],
            [[-6, -3, -0.5, 0, 1.5, 3, 4, 7]],
            y,
        )
    )
    yield "cdd37e4", list(
        product(
            ["freedmanDiaconis", "scott", "sturges"],
            [
                [None, None, None],
                ["oops", "6", None],
                ["4", "4", 4, None],
                [5, 5, 5, 5, 5, 5, 6, 5],
                [0, 0, 0, 0, 0, 0, 4],
                [0, 1, 1, 1, 1, 1, 1, 1, 9],
                [-8, -5, -1, 4],
                [1, 2, 3, 4, 8, 13, 21],
            ],
            [-11],
            [24],
        )
    )
    yield "2e7ffcc", list(
        product(["asc", "desc", "quantileSorted"], [-8, 0, 1, 1.25, 3.9, 6.5, 7, "bad"])
    )
    yield "4e126a7", list(
        product(
            ["object", "asc", "accessor", "desc"],
            [[-20, -3, -3, 4, 8, 9, 22]],
            [-22, -3, 0, 21, 42, "nan"],
        )
    )
    yield "73413b9", list(
        product(
            [".6~e", ".6~g", ".6~r", ".7~f", ".3g", "~s"],
            ["1.15e+30", "-3.907e-30", "24000", "42.03125"],
        )
    )
    yield "6522f86", list(
        product(["", "N/A."], ["*^15.4g", "=+11.1f", "08.3f", ">15.1%"], ["nan", "missing", 12.25])
    )
    yield "932d0c1", list(
        product([".6s", ".1s", ".6r"], ["-0", "-Infinity", "0", "1.5"], [1e-9, 1e18])
    )
    yield "228409f", list(
        product(
            ["+.0f", "+.3%", "+.3g", "(.0f", " .0f", ".0%"], ["-0", "-0.0000009", "0", "-17.11"]
        )
    )
    yield "5c8f6e6", list(
        product(["empty", "nan", "symbol", "undefined", "false", "obj"], y, [0, 3])
    )
    yield "e31ee01", [
        (kind, a, b, cycle)
        for kind, (a, b), cycle in product(
            ["Map", "Set"],
            [
                ("aaaa", "aaaa"),
                ("aabb", "aaab"),
                ("aBAc", "caAB"),
                ("AaBb", "aaBB"),
                ("zzmnn", "zmnnn"),
                ("zZzaa", "zazaZ"),
            ],
            y,
        )
    ]
    yield "f64d990", [
        (kind, "clouds", a, b)
        for kind, (a, b) in product(
            y,
            [
                (0, 6),
                (6, 0),
                (6, 6),
                (-6, 5),
                (5, -6),
                (-7, 1),
                (0, 7),
                (-1, -2),
                (1, 4),
                (0, 0),
                (6, -6),
                (-6, 6),
            ],
        )
    ]
    yield "f6fd605", list(product(y, y, ["self", "object", "list"], y))


NAMES = {
    "5c8f6e6": ("token", "throws", "arity"),
    "f6fd605": ("array", "cycle", "kind", "unavailable"),
    "2e7ffcc": ("mode", "k"),
}


def cases():
    out = {}
    for h, rows in examples():
        b = CASES[h]
        keys = NAMES.get(h, b.surface.spec["properties"])
        points = [dict(zip(keys, x, strict=True)) for x in rows]
        past = {
            encode(x) for x in b.legacy + inputs(h) + [v for _, values in b.steps for v in values]
        }
        check(
            all(not accepts(b.surface.spec, x) and encode(x) not in past for x in points),
            "overlap " + h,
        )
        check(len(set(map(encode, points))) == len(points) == 24, "sample mismatch")
        api = CUSTOM.get(h, b.surface.api)
        out[h] = (points, [probe(api, x) for x in points])
    check(set(IDS) == out.keys(), "missing task")
    return out
