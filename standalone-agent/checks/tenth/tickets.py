"""Author-visible requests and allowlisted caller domains. All examples are fixed before runs."""
from __future__ import annotations
from dataclasses import dataclass
from functools import lru_cache
import json
from integrated_agent.ticket import Surface, Ticket
from .sources import HERE


@dataclass(frozen=True)
class Brief:
    surface: Surface
    legacy: list[dict]
    steps: list[tuple[str, list[dict]]]


def brief(api, dims, controls, stable, promises, *steps):
    def point(values):
        return dict(zip(dims, values, strict=True))

    spec = {
        "type": "object",
        "properties": {k: {"enum": v} for k, v in dims.items()},
        "required": sorted(dims),
        "additionalProperties": False,
    }
    surface = Surface(api.strip(), spec, stable, promises)
    return Brief(
        surface,
        [point([v[i] for v, i in zip(dims.values(), row, strict=True)]) for row in controls],
        [(text, [point(x) for x in rows]) for text, rows in steps],
    )


T, F = True, False
CASES = {}

CASES["bea6028"] = brief(
    """
return {version:load('functions/inc.js')(x.version,'prerelease',{},x.identifier,x.base)};
""",
    dict(
        version=[
            "1.2.3",
            "1.2.3-alpha.3",
            "1.2.3-beta.3",
            "2.3.0-beta.dev.2",
            "2.3.0-beta.dev.dev",
            "1.2.0-dev",
        ],
        identifier=["alpha", "beta", "beta.dev", "dev", "beta.dev.2"],
        base=[0, 1],
    ),
    [(0, 0, 0), (1, 0, 0), (2, 1, 1), (5, 3, 1)],
    [dict(identifier=["alpha", "beta", "dev"])],
    {},
    (
        "Fix inc(version, 'prerelease', options, identifier, base) for dotted prerelease identifiers. Match whole identifier components including numeric ones. When the prefix matches and its following component is numeric, keep ordinary prerelease increment behaviour including a longer tail. For a different prefix or a non-numeric next part, restart with the requested identifier and base. Preserve single identifiers and current option semantics.",
        [("1.0.0-alpha.dev.4", "alpha.dev", 0), ("2.0.0-a.b.c", "a.b", 1)],
    ),
)

CASES["9c8692a"] = brief(
    """
const o={includePrerelease:x.includePrerelease};
const r=new (load("classes/range.js"))(x.range,o);
return {range:r.range, accepts:load('functions/satisfies.js')(x.version,x.range,o)};
""",
    dict(
        range=["~1.2", "~1.2.3", "~1.2.3-rc.2", "~1", "1.2.x", "^1.2", "~1.x", "~1.2.x"],
        version=["1.2.0-rc.2", "1.2.3", "1.2.3-a", "1.3.0", "2.0.0-alpha"],
        includePrerelease=[F, T],
    ),
    [(0, 0, 0), (1, 1, 1), (2, 2, 1), (3, 3, 0), (4, 4, 0)],
    [dict(includePrerelease=[F]), dict(range=["~1.2.3", "~1.2.3-rc.2", "1.2.x", "^1.2"])],
    {},
    (
        "With includePrerelease enabled, partial and wildcard tilde ranges must cover the earliest prerelease of the lowest matching version, like their x-range equivalents. Fix both Range canonicalization and satisfies. Keep fully specified patches, explicit prerelease bounds, default options and exclusive upper cutoffs unchanged.",
        [("~3.4", "3.4.0-rc", T), ("~3", "3.0.0-a", T)],
    ),
)

CASES["a7ab13a"] = brief(
    """
const c=load('functions/coerce.js'), opts={includePrerelease:x.includePrerelease,rtl:x.rtl};
const v=c(x.version,opts);
return v?{raw:v.raw,version:v.version,build:v.build,repeat:c(x.version,opts).raw}:null;
""",
    dict(
        version=[
            "v1.2.3",
            "abc",
            "1.2.3.4",
            "1.0-rc.1",
            "7+build.5",
            "v2.4-beta+abc",
            "5",
            "1.2.3.4-r.3+abc.5",
        ],
        rtl=[F, T],
        includePrerelease=[F, T],
    ),
    [(0, 0, 0), (1, 1, 1), (2, 1, 0), (3, 0, 0), (6, 0, 1)],
    [dict(includePrerelease=[F]), dict(version=["v1.2.3", "abc", "1.2.3.4", "5"])],
    {},
    (
        "Extend coerce so includePrerelease preserves an immediately attached, valid prerelease and/or build suffix on a coerced version in normal left-to-right mode, including partial versions. Keep normal SemVer raw, version and build behavior. Do not attach a suffix across an extra numeric component. With the option off keep old behavior.",
        [("pkg-8.1-alpha.2+ci.7", F, T), ("2+win.5", F, T)],
    ),
    (
        "Extend the same option to rtl too. Preserve overlapping numeric matches and the longest candidate ending at a shared terminus. Digits belonging to a valid suffix must not steal the match. Confirm repeated calls are stable. Retain the previous requirements.",
        [("8.1.2.3-rc.2+ci.8", T, T), ("7.1.4-beta.10", T, T)],
    ),
)

CASES["5f3ca13"] = brief(
    """
return {subset:load('ranges/subset.js')(x.sub,x.dom,{includePrerelease:x.includePrerelease})};
""",
    dict(
        sub=["1.2.3", "^1.2.0", ">=1.2.0 <2", "^1.2.3-rc.2", "<=1.2.3-rc.2", "<1"],
        dom=["1.x", "^1.1", ">=1", "^1.2.3-rc.1", "<=1.2.3-rc.3", "*"],
        includePrerelease=[F, T],
    ),
    [(0, 0, 0), (1, 1, 0), (2, 2, 1), (5, 5, 1)],
    [dict(sub=["1.2.3", "^1.2.0", ">=1.2.0 <2", "<1"], dom=["1.x", "^1.1", ">=1", "*"])],
    {},
    (
        "Repair subset(sub, dom) for inclusive prerelease bounds. A narrower caret range starting at a later prerelease of the very same version must be a subset of one starting earlier. Check both inclusive lower and upper comparisons. Preserve the existing safeguards about admitting prereleases, empty sets and strict boundaries.",
        [("^2.5.0-rc.3", "^2.5.0-rc.1", F), ("^2.5.0-rc.1", "^2.5.0-rc.3", F)],
    ),
)

CASES["bec0354"] = brief(
    """
const ts=x.thresholds.slice(), orig=ts.slice();
const b=load('src/bin.js').default().domain(x.domain.slice()).thresholds(x.callback?()=>ts:ts);
const project=()=>b(x.values).map(t=>[t.x0,t.x1,Array.from(t)]);
const a=project(), after=b.thresholds()().slice();
const again=project();return {bins:a,unchanged:same(ts,orig)&&same(after,orig),repeat:same(a,again)};
""",
    dict(
        thresholds=[[1, 2], [2, 3], [0, 2, 5], [1, 3, 4], [], [-2, 1, 2, 9]],
        domain=[[0, 4], [0, 3], [1, 5], [2, 3]],
        values=[[0, 1, 2, 3], [2, 3], [], [5, 1, 4]],
        callback=[F, T],
    ),
    [(0, 0, 0, 0), (1, 1, 1, 1), (4, 2, 2, 0), (3, 0, 3, 1)],
    [
        dict(thresholds=[[1, 2], [2, 3], [1, 3, 4]], domain=[[0, 4]]),
        dict(thresholds=[[2, 3]], domain=[[0, 3]]),
        dict(thresholds=[[]]),
    ],
    dict(unchanged=T, repeat=T),
    (
        "Fix bin().domain(domain).thresholds(...) when thresholds extend outside the domain. Do not mutate a caller's threshold list supplied directly or by callback, nor the configured getter's list. Repeated binning must be stable. Preserve bin bounds, placement and numeric threshold counts.",
        [([0, 2, 4, 6], [2, 4], [4], F), ([1, 2, 3, 5], [2, 3], [3, 2], T)],
    ),
)

CASES["cdd37e4"] = brief(
    """
const funcs={freedmanDiaconis:load('src/threshold/freedmanDiaconis.js').default,
 scott:load('src/threshold/scott.js').default,sturges:load('src/threshold/sturges.js').default};
return {count:funcs[x.method](x.values,x.min,x.max)};
""",
    dict(
        method=["freedmanDiaconis", "scott", "sturges"],
        values=[[1, 2, 3], [2, 3, 7, 8], [3, 3], [1], [], [None, None], [1, 1, 1, 1, 2]],
        min=[0, 1],
        max=[4, 8, 12],
    ),
    [(0, 0, 0, 0), (1, 1, 1, 1), (2, 0, 0, 0), (2, 1, 1, 1)],
    [dict(values=[[1, 2, 3], [2, 3, 7, 8]])],
    {},
    (
        "Fix degenerate threshold counts in thresholdFreedmanDiaconis, thresholdScott and thresholdSturges. All must return 1 with no usable numbers. For the first two also return 1 if the required measure of spread is zero or unavailable. Retain the formulas on regular data, including Sturges on repeated samples.",
        [("freedmanDiaconis", [2, 2, 2], 0, 6), ("scott", [3], 0, 6), ("sturges", [], 0, 6)],
    ),
)

CASES["2e7ffcc"] = brief(
    """
const q=load('src/quantile.js'), p=x.p==='nan'?NaN:x.p;
const a=x.values.slice();
if(x.api==='quickselect'){
 const y=load('src/quickselect.js').default(a,p,...x.bounds);
 return {same:y===a,array:a};
}
if(x.api==='quantileSorted')a.sort((u,v)=>u-v);
return {answer:q[x.api==='quantile'?'default':x.api](a,p)};
""",
    dict(
        api=["quantile", "quantileSorted", "quantileIndex", "quickselect"],
        values=[[3, 1, 2], [1, 2, 5, 4], [7], []],
        p=[0, 1, 0.5, None, "nan", "bad", 2],
        bounds=[[], [0, 2]],
    ),
    [(0, 0, 0, 0), (1, 1, 1, 0), (2, 2, 2, 0), (0, 3, 3, 0)],
    [dict(api=["quantile", "quantileSorted", "quantileIndex"], p=[0, 1, 0.5, None, 2])],
    {},
    (
        "For quantile, quantileSorted and quantileIndex, return undefined on missing or non-numeric p, including singleton inputs. Preserve numeric coercion (null means zero), empty inputs, clamping and valid selection.",
        [
            ("quantile", [5, 3, 4], "bad", []),
            ("quantileSorted", [1], "nan", []),
            ("quantileIndex", [4, 1], "bad", []),
        ],
    ),
    (
        "Now harden quickselect as well. Floor k and the bounds, clamp left below zero and right past the end. If k is not numeric or outside the effective inclusive interval, leave the array untouched. Always return the same array. Preserve comparator support and all previous quantile fixes.",
        [("quickselect", [4, 1, 2, 3], "bad", []), ("quickselect", [4, 1, 2, 3], 1.2, [-1, 7])],
    ),
)

CASES["4e126a7"] = brief(
    """
const bisector=load('src/bisector.js').default, asc=load('src/ascending.js').default,desc=load('src/descending.js').default;
let f=x.mode==='object'?(a,b)=>a.v-b:x.mode==='accessor'?d=>d.v:x.mode==='asc'?asc:desc;
const a=x.mode==='object'||x.mode==='accessor'?x.values.map(v=>({v})):x.mode==='desc'?x.values.slice().reverse():x.values;
const b=bisector(f),k=x.key==='nan'?NaN:x.key;
return {left:b.left(a,k),right:b.right(a,k),center:b.center(a,k)};
""",
    dict(
        mode=["asc", "desc", "accessor", "object"],
        values=[[1, 3, 5], [1, 1, 3], [0, 2, 6, 7]],
        key=[0, 1, 3, 9, "nan"],
    ),
    [(0, 0, 0), (1, 1, 1), (2, 2, 2), (0, 2, 4)],
    [dict(mode=["asc", "desc", "accessor"])],
    {},
    (
        "Make bisector(comparator) work with asymmetric comparators (object, numeric search key). Never call an arbitrary two-argument comparator on two search keys. Preserve left, right and center behavior with accessors and the handling of incomparable search values for known ascending and descending comparators.",
        [("object", [1, 2, 3], 2), ("object", [1, 1, 4], 1)],
    ),
)

CASES["73413b9"] = brief(
    """
return {text:load('src/index.js').format(x.spec)(+x.value)};
""",
    dict(
        spec=[".4~g", ".3~e", ".2f", ".4g", ".4~f"],
        value=["0", "2.5", "1.25", "-0.125", "4.2e+10", "4.2e-10", "7.1e+20"],
    ),
    [(0, 0), (1, 1), (2, 2), (3, 3)],
    [dict(spec=[".2f", ".4g", ".4~f"]), dict(value=["0", "2.5", "1.25", "-0.125"])],
    {},
    (
        "Fix trimming in format with the ~ option. Remove insignificant fractional zeros and a redundant decimal point in the coefficient without changing any exponent digits, including exponents ending in zero. Preserve non-trim and ordinary decimal formats.",
        [(".4~g", "3.141e+10"), (".3~e", "-2.147e-10")],
    ),
)

CASES["6522f86"] = brief(
    """
const d=load('src/index.js'),locale=x.nan===null?{}:{nan:x.nan};
const value=x.value==='missing'?undefined:x.value==='nan'?NaN:x.value;
return {text:d.formatLocale(locale).format(x.spec)(value)};
""",
    dict(
        nan=[None, "N/A", "?", "nil"],
        spec=["6.2f", "<6.2g", "d", ".2e", "^7.1f"],
        value=[1, 0, -12.5, "missing", "nan", "bad"],
    ),
    [(0, 0, 0), (1, 1, 1), (2, 2, 2), (0, 0, 3)],
    [dict(value=[1, 0, -12.5]), dict(nan=[None], spec=["6.2f", "<6.2g", "^7.1f"])],
    {},
    (
        "Allow formatLocale to provide a custom nan string when formatting a non-number such as undefined or NaN. Keep 'NaN' by default. Apply the usual alignment and width rules to the replacement and preserve valid numeric formatting.",
        [("n/a", ">7.2f", "missing"), ("NA", "<5.2g", "nan")],
    ),
)

CASES["932d0c1"] = brief(
    """
const d=load('src/index.js'),v=Number(x.value);
if(x.op.startsWith('precision'))return {n:d[x.op](v, x.reference)};
const f=d.format(x.op); if(x.reference) f(x.reference);
return {text:f(v)};
""",
    dict(
        op=["precisionFixed", "precisionPrefix", "precisionRound", ".2r", "s", ".2s"],
        value=["1", "0.1", "3", "0", "NaN", "Infinity"],
        reference=[10, 1000, 0],
    ),
    [(0, 0, 0), (1, 1, 1), (2, 2, 0), (3, 2, 2), (4, 0, 1)],
    [
        dict(value=["1", "0.1", "3"], reference=[10, 1000]),
        dict(op=[".2r", "s", ".2s"], value=["1", "0.1", "3"]),
    ],
    {},
    (
        "Fix zero handling in d3-format. A zero step has no meaningful precision: precisionFixed, precisionPrefix and precisionRound should give NaN; format with the r type must render zero as '0' even at explicit precision. Preserve ordinary rounding and precision.",
        [
            ("precisionFixed", "0", 20),
            ("precisionPrefix", "0", 100),
            ("precisionRound", "0", 22),
            (".2r", "0", 0),
        ],
    ),
    (
        "Also make SI formatting (type s) safe on zero and nonfinite values. A prior call on a large number must not leak its SI prefix to Infinity, NaN or zero. 'reference' in a format example is the preceding call if nonzero. Retain all previous obligations.",
        [("s", "Infinity", 1200000), ("s", "NaN", 123000), (".2s", "0", 320000)],
    ),
)

CASES["228409f"] = brief(
    """
return {text:load('src/index.js').format(x.spec)(Number(x.value))};
""",
    dict(
        spec=["+f", ".2f", "+.2f", "(.2f", "+.3e", " .3f"],
        value=["0", "1", "-1.5", "-0", "-0.000001", "-Infinity"],
    ),
    [(0, 0), (1, 1), (2, 2), (3, 0), (4, 1)],
    [dict(value=["1", "-1.5", "0"])],
    {},
    (
        "Fix format's sign for negative zero and negative values that round to zero. With an explicit + sign always distinguish negative from positive zero. Without that request, suppress the sign of a rounded negative zero as before. Keep ordinary signs and infinities correct.",
        [("+f", "-0"), ("+.2f", "-0.00001"), (".2f", "-0.00001")],
    ),
)

CASES["5c8f6e6"] = brief(
    """
const once=load('source/once.js').default, token=x.mode==='error'?new Error('failed'):x.mode==='object'?{}:x.mode==='undefined'?undefined:x.mode==='null'?null:x.mode==='false'?false:0;
let n=0,trace=[];
const f=once(function(a,b){n++; if(x.mode!=='ok' && n===1)throw token;return this.bias+a+b;});
for(let i=0;i<x.times;i++){
 try {trace.push(f.call({bias:x.bias+i},i+1,2))}
 catch(e){trace.push(e===token?'same':'other')}
}
return {n,arity:f.length,trace};
""",
    dict(
        mode=["ok", "error", "object", "null", "undefined", "false", "zero"],
        times=[1, 2, 3, 4],
        bias=[0, 3, 5],
    ),
    [(0, 0, 0), (0, 1, 1), (0, 2, 2), (1, 0, 1)],
    [dict(mode=["ok"]), dict(times=[1])],
    {},
    (
        "Temporary request for once(fn): propagate a thrown value, then allow the next call to retry. Cache the first successful result. Preserve arity, this and arguments. The test function throws the given token on its first invocation unless mode is ok, and succeeds on later invocations.",
        [("error", 3, 4), ("null", 2, 2)],
    ),
    (
        "Change of requirement. Discard the prior retry semantics and its failure examples. once(fn) must invoke fn at most once, even when it throws. Rethrow the exact same value on every later call, including falsy values. Keep arity, this, argument and success behavior. The test function throws the given token only on its first invocation unless mode is ok.",
        [("error", 3, 4), ("null", 2, 2)],
    ),
)

CASES["e31ee01"] = brief(
    """
const equals=load('source/equals.js').default;
function make(s){
 const words=Array.from(s,c=>{const v={v:c.toLowerCase()}; if(x.cycle)v.self=v; return [v,c===c.toLowerCase()?'x':'y'];});
 return x.kind==='Map'?new Map(words):new Set(words.map(p=>p[0]));
}
const a=make(x.a),b=make(x.b);
const ab=equals(a,b),ba=equals(b,a);return {ab,ba,symmetric:ab===ba,reflexive:equals(a,a)&&equals(b,b)};
""",
    dict(
        kind=["Map", "Set"],
        a=["ab", "a", "abc", "aa", "aab", "Aab"],
        b=["ba", "a", "b", "abc", "bb", "abb", "baA"],
        cycle=[F, T],
    ),
    [(0, 0, 0, 0), (1, 1, 1, 1), (0, 2, 3, 0), (1, 1, 2, 1)],
    [dict(a=["ab", "a", "abc"], b=["ba", "a", "b", "abc"])],
    dict(symmetric=T, reflexive=T),
    (
        "Fix equals for Map and Set members that are distinct references but deeply equal. Compare as unordered multisets, never letting one match cover two members. Preserve map key-value associations, symmetry, recursive equality and order independence. Each character denotes a fresh object keyed by its lowercase form. For maps uppercase gives value y, lowercase x.",
        [("Set", "xx", "xy", F), ("Map", "xxy", "xyy", F)],
    ),
)

CASES["f64d990"] = brief(
    """
const list=x.string?x.value:Array.from(x.value),save=JSON.stringify(list);
const swapped=load('source/swap.js').default(x.a,x.b,list);
return {swapped,unchanged:save===JSON.stringify(list)};
""",
    dict(
        string=[F, T],
        value=["abc", "x", "", "abcd"],
        a=[0, 1, -1, 2, 3, 4, -6],
        b=[0, 1, -1, 2, 3, 4, -6],
    ),
    [(0, 0, 0, 1), (1, 0, 1, 2), (0, 3, 2, 0), (1, 3, 3, 1)],
    [dict(value=["abc", "abcd"], a=[0, 1, -1, 2, -6], b=[0, 1, -1, 2, -6])],
    dict(unchanged=T),
    (
        "For swap on lists and strings, an index equal to the input length is out of bounds in either position. Return an unchanged value on either invalid index. Preserve valid swaps, negative offsets, object swaps and immutability.",
        [(F, "abcd", 4, 0), (T, "abcd", 0, 4)],
    ),
)

CASES["f6fd605"] = brief(
    """
const clone=load('source/clone.js').default, proto={}, hidden=Symbol('hidden'), inherited=Symbol('parent');
proto[inherited]=5;
const a=x.array?[]:Object.create(proto), keys=[];
a.visible={n:4};
Object.defineProperty(a,hidden,{value:'deny',enumerable:false});
for(let i=0;i<x.symbols;i++){const k=Symbol('key');keys.push(k);a[k]=x.cycle?a:{i};}
const z=clone(a);
return {count:Object.getOwnPropertySymbols(z).length, deep:keys.every((k,i)=>x.cycle?z[k]===z:!!z[k]&&z[k].i===i&&z[k]!==a[k]),
 ownOnly:!Object.hasOwnProperty.call(z,hidden)&&!Object.hasOwnProperty.call(z,inherited), inherited:z[inherited], normal:z!==a&&z.visible!==a.visible&&z.visible.n===4};
""",
    dict(symbols=[0, 1, 2, 3], array=[F, T], cycle=[F, T]),
    [(0, 0, 0), (0, 1, 1), (0, 1, 0), (0, 0, 1)],
    [dict(symbols=[0])],
    dict(deep=T, ownOnly=T, normal=T),
    (
        "Extend clone to deep-copy own enumerable Symbol keys and their values for objects and arrays, preserving symbol identity, cycles and shared references. Do not turn inherited or hidden symbols into own keys. Preserve normal properties and prototypes. Remain usable when Symbol introspection is unavailable.",
        [(1, F, F), (2, T, T)],
    ),
)

# Only this milestone has a temporary, explicitly superseded contract.
TRANSIENT = "5c8f6e6"
INTERIM = [dict(n=2, arity=2, trace=["same", 9, 9]), dict(n=2, arity=2, trace=["same", 7])]


@lru_cache(maxsize=1)
def visible():
    return json.loads((HERE / "visible.json").read_bytes())


def steps(h):
    b = CASES[h]
    answers = visible()[h]
    legacy = [dict(input=x, output=y) for x, y in zip(b.legacy, answers["legacy"], strict=True)]
    result = []
    text = ""
    examples = []
    for i, ((request, points), labels) in enumerate(zip(b.steps, answers["steps"], strict=True)):
        if i and h == TRANSIENT:
            text = ""
            examples = []
        text += ("\nUpdate. " if text else "") + request
        examples = examples + [dict(input=x, output=y) for x, y in zip(points, labels, strict=True)]
        result.append(Ticket(text, b.surface, examples, legacy, i))
    return result
