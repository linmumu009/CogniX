"""Maintenance briefs, caller grammars and executable projections. No solution or test imports."""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from typing import Callable

from adjudication.mandate import Mandate, Rule
from discovery.record import digest, encode
from engineering.workspace import revision
from .callers import imports, prelude


@dataclass(frozen=True)
class Ticket:
    mandate: Mandate
    public: dict[str, str]
    program: str
    output: str

    def body(self, point):
        case = self.mandate.find(point)
        if not case:
            raise ValueError("not a caller input")
        return "const args=JSON.parse(" + encode(case.arguments) + ");\n" + self.program


def brief(k, task: str, axes: dict, output: str, run: str, expected: Callable, tests: list[str]):
    prefix = prelude(k)
    public = {"accept" + str(i + 1): prefix + b for i, b in enumerate(tests)}
    driver = (
        prefix
        + "const ["
        + ",".join(axes)
        + "]=args;\n"
        + run
        + "\nreturn JSON.stringify({result,detail});"
    )
    scope = digest([revision(imports(k)), public, driver, output])
    m = Mandate.issue(
        task,
        axes,
        ("result", "detail"),
        (Rule("maintenance request / result", "must", lambda x: {"result": expected(*x)}),),
        scope,
    )
    return Ticket(m, public, driver, output)


def decimal(n, width, version):
    s = str(n)
    if "e" in s or not width:
        return s
    p, dot, frac = s.partition(".")
    return p + "." + frac.ljust(width, "0")


def stamp(h, m, s, ms):
    tail = f"T{h}:{m}:{s}"
    return "2019-03-04" + (
        tail + "." + ms + "Z" if ms != "000" else "" if tail == "T00:00:00" else tail
    )


def spelling(s, casing):
    return {
        "lower": s,
        "upper": s.upper(),
        "title": s.title(),
        "last": s[:-1] + s[-1].upper(),
        "alternating": s[0] + s[1].upper() + s[2:],
    }[casing]


@lru_cache(None)
def get(k):
    if k == "decimal":
        return brief(
            k,
            "Serialize a number with minFractionDigits in YAML 1.1 and 1.2. Preserve sign including negative zero. Right-pad ordinary decimal notation with zeros to at least the requested width after the point. No rounding. Keep exponent notation intact.",
            {
                "n": ["1.25", "0", "3.141", "-3", "-0.5", "1e+25", "1e-8", "-0"],
                "width": [0, 1, 2, 4],
                "version": ["1.2", "1.1"],
            },
            "result is document text without the final LF. detail is the node format or null.",
            """const d=new YAML.Document(Number(n),{version});
d.contents.minFractionDigits=width;
const result=d.toString().trimEnd(),detail=d.contents.format??null;""",
            decimal,
            [
                "return YAML.stringify(12)==='12\\n';",
                "const d=new YAML.Document(1.5);d.contents.minFractionDigits=2;return String(d)==='1.50\\n';",
                "return YAML.stringify(-Infinity)==='-.inf\\n';",
            ],
        )
    if k == "literal":

        def json_bool(prefix, token, suffix):
            s = prefix + token + suffix
            return [s == "true", 0] if s in ("true", "false") else [s, 1]

        return brief(
            k,
            "The JSON schema accepts only complete lowercase true and false boolean scalars. Other bare words here remain strings with one unresolved scalar error. In particular these aren't prefix matches.",
            {
                "prefix": ["", "x", "_", "false"],
                "token": ["true", "false", "True", "FALSE"],
                "suffix": ["", "x", "_", "true"],
            },
            "Parse prefix+token+suffix as a scalar. result is [toJS value, error count]. detail is error codes.",
            """const d=YAML.parseDocument(prefix+token+suffix,{schema:'json'});
const result=[d.toJS(),d.errors.length],detail=d.errors.map(e=>e.code);""",
            json_bool,
            [
                "return YAML.parse('false',{schema:'json'})===false;",
                "return YAML.parseDocument('text',{schema:'json'}).errors.length===1;",
                "return YAML.parse('true',{schema:'json'})===true;",
            ],
        )
    if k == "clock":
        return brief(
            k,
            "Serialize UTC dates as YAML 1.1 timestamps. Use the ISO string for nonzero milliseconds. For whole seconds omit the millisecond suffix and Z. Emit just the date at exact midnight, otherwise keep the full time with seconds.",
            {
                "hour": ["08", "00", "17", "23"],
                "minute": ["19", "00", "59"],
                "second": ["12", "00", "59"],
                "ms": ["000", "080", "999"],
            },
            "Use 2019-03-04 UTC. result is the scalar string without trailing LF. detail is the type after reading it back.",
            """const x='2019-03-04T'+hour+':'+minute+':'+second+'.'+ms+'Z';
const result=YAML.stringify(new Date(x),{version:'1.1'}).trimEnd();
const detail=typeof YAML.parse(result,{version:'1.1'});""",
            stamp,
            [
                "return YAML.stringify(new Date('2020-06-01T00:00:00.000Z'),{version:'1.1'})==='2020-06-01\\n';",
                "return YAML.stringify(new Date('2020-06-01T04:10:11.008Z'),{version:'1.1'})==='2020-06-01T04:10:11.008Z\\n';",
            ],
        )
    if k == "float":

        def special(sign, word, version):
            if word.lower() == "inf":
                return ["number", ("-" if sign == "-" else "") + "Infinity"]
            return ["string", sign + "." + word] if sign else ["number", "NaN"]

        return brief(
            k,
            "In both the core and YAML 1.1 schema the .inf forms allow either sign, the .nan forms allow no sign. Preserve non-matching tokens as strings. Use the three conventional spellings of each shown in the input grid.",
            {
                "sign": ["", "+", "-"],
                "word": ["inf", "Inf", "INF", "nan", "NaN", "NAN"],
                "version": ["1.2", "1.1"],
            },
            "Parse sign+'.'+word. result is [typeof value,String(value)]. detail is the reprinted scalar.",
            """const d=YAML.parseDocument(sign+'.'+word,{version}),v=d.toJS();
const result=[typeof v,String(v)],detail=String(d).trimEnd();""",
            special,
            [
                "return YAML.parse('-.inf')===-Infinity;",
                "return Number.isNaN(YAML.parse('.NAN',{version:'1.1'}));",
                "return YAML.parse('+.Inf',{version:'1.1'})===Infinity;",
            ],
        )
    if k == "style":

        def styled(word, casing, shape):
            s = spelling(word, casing)
            return word in ("yes", "true", "on") if s in (word, word.upper(), word.title()) else s

        return brief(
            k,
            "Read boolean words in YAML 1.1. Accept lowercase, uppercase or initial capital. For other spellings retain the exact string, including in a flow sequence.",
            {
                "word": ["no", "false", "off", "yes", "true", "on"],
                "casing": ["lower", "upper", "title", "last", "alternating"],
                "shape": ["root", "sequence"],
            },
            "last/alternating uppercase only the last/second letter respectively. result is the decoded first or root scalar. detail is reprinted text.",
            """const s=({lower:word,upper:word.toUpperCase(),title:word[0].toUpperCase()+word.slice(1),last:word.slice(0,-1)+word.slice(-1).toUpperCase(),alternating:word[0]+word[1].toUpperCase()+word.slice(2)})[casing];
const d=YAML.parseDocument(shape==='root'?s:'[ '+s+' ]',{version:'1.1'});
const result=shape==='root'?d.toJS():d.toJS()[0],detail=String(d).trimEnd();""",
            styled,
            [
                "return YAML.parse('No',{version:'1.1'})===false;",
                "return YAML.parse('OFF',{version:'1.1'})===false;",
                "return YAML.parse('TRUE',{version:'1.1'})===true;",
            ],
        )
    if k == "pair":
        return brief(
            k,
            "Round-trip a two-section block mapping in the supplied canonical layout. The gap belongs between sections and is preserved exactly, including when the nested value is empty.",
            {
                "first": ["item", "entry", "data"],
                "value": ["\n    # keep\n    value", " 3", "", " ok"],
                "gap": ["\\n", "\\n\\n"],
                "last": ["next", "end"],
            },
            "Input is 'first:\\n  '+first+':'+value+gap+last+':\\n  final: 2\\n' (gap denotes real newlines). result is exact document text. detail is the parsed data.",
            r"""const src='first:\n  '+first+':'+value+gap.replaceAll('\\n','\n')+last+':\n  final: 2\n';
const d=YAML.parseDocument(src),result=String(d),detail=d.toJS();""",
            lambda first, v, g, last: "first:\n  "
            + first
            + ":"
            + v
            + g.replace("\\n", "\n")
            + last
            + ":\n  final: 2\n",
            [
                r"const s='a: 1\nb:\n'; return String(YAML.parseDocument(s))===s;",
                r"const s='first:\n  x:\n    # foo\n    hi\nlast: 4\n'; return String(YAML.parseDocument(s))===s;",
                r"const s='a: x\n\nb: y\n';return String(YAML.parseDocument(s))===s;",
            ],
        )
    if k == "document":
        return brief(
            k,
            "Stringifying a parsed YAML Document without a replacer must match printing that document. Retain the comments. Print a single blank line before a separate trailing document comment. Plain data still serializes normally.",
            {
                "key": ["x", "title", "id"],
                "value": ["1", "word", "true"],
                "tail": ["", " # note\\n", "\\n# note\\n", "\\n\\n# note\\n"],
            },
            "Source is key+': '+value followed by tail (literal backslash-n means LF, empty tail uses LF). result is YAML.stringify(doc). detail is doc.toString().",
            r"""const src=key+': '+value+(tail.replaceAll('\\n','\n')||'\n');
const d=YAML.parseDocument(src),result=YAML.stringify(d),detail=String(d);""",
            lambda key, v, t: key + ": " + v + document_tail(t),
            [
                r"return YAML.stringify({id:2})==='id: 2\n';",
                r"return YAML.stringify(['x'])==='- x\n';",
                "return YAML.stringify(undefined)===undefined;",
            ],
        )
    if k == "scalar":
        return brief(
            k,
            "With the failsafe schema retain the exact plain scalar mapping. Empty values are empty strings in this schema. Preserve scalar text, key order and the final newline.",
            {
                "key": ["title", "term", "id"],
                "value": ["alpha", "1", "true", "", "null"],
                "prefix": ["", "start: ok\\n"],
            },
            "Source is prefix+key+':'+(value?' '+value:'')+'\\n'. result is [get(key), document text]. detail is number of errors.",
            r"""const src=prefix.replaceAll('\\n','\n')+key+':'+(value?' '+value:'')+'\n';
const d=YAML.parseDocument(src,{schema:'failsafe'}),result=[d.get(key),String(d)],detail=d.errors.length;""",
            lambda key, v, p: [
                v,
                p.replace("\\n", "\n") + key + ":" + (" " + v if v else "") + "\n",
            ],
            [
                r"const s='name: ab\n';return String(YAML.parseDocument(s,{schema:'failsafe'}))===s;",
                r"return YAML.stringify({'abc':'a: b'}).includes('\"a: b\"');",
            ],
        )
    if k in ("address", "heading", "setter", "label", "storage"):
        return commands(k)
    return differences(k)


def document_tail(t):
    tail = t.replace("\\n", "\n") or "\n"
    return "\n\n" + tail.lstrip("\n") if tail.startswith("\n#") else tail


def commands(k):
    if k == "address":

        def endpoint(flag, host, port):
            if port == "0":
                return flag + "=" + host + ":0"
            return flag + "=" + host + ":" + str(int(port or "9229") + 1)

        return brief(
            k,
            "Forward a debug flag for a child with the same host and next port. Accept a hostname, IPv4 or bracketed IPv6 literal. The default port is 9229. An explicit 0 means dynamic allocation and stays unchanged.",
            {
                "flag": ["--inspect", "--inspect-wait", "--inspect-brk", "--inspect-port"],
                "host": ["db", "192.0.2.3", "[::1]", "[2001:db8::4]"],
                "port": ["81", "", "0", "3200"],
            },
            "Argument is flag+'='+host+(port?':'+port:''). result is the rewritten flag. detail is the input array after calling. This is a pure text transform with no network or spawning.",
            """const a=[flag+'='+host+(port?':'+port:'')];
const result=bump(a)[0],detail=a;""",
            endpoint,
            [
                "return same(bump(['--inspect=example.org']),['--inspect=example.org:9230']);",
                "return same(bump(['other','--inspect-wait=app:42']),['other','--inspect-wait=app:43']);",
                "return bump(['--inspect-port=0'])[0]==='--inspect-port=0';",
            ],
        )
    if k == "heading":
        return brief(
            k,
            "Publish a grouped help option. If either alias is occupied, display the other under the configured heading with its description. If both are taken, omit the built-in option.",
            {
                "clash": ["none", "short", "long", "both"],
                "group": ["About:", "Guide:", "Extra:"],
                "method": ["inline", "default"],
            },
            "Short/long flags are -h and --help. result is [published short or null, long or null, heading or null, description or null]. detail is formatted help. Inline description is 'display help', command default is 'display help for command'.",
            """const c=new Command().name('sample');
if(clash==='short'||clash==='both') c.option('-h, --host <host>');
if(clash==='long'||clash==='both') c.option('--help <topic>');
if(method==='inline')c.addHelpOption(new Option('-h, --help','display help').helpGroup(group));
else c.optionsGroup(group).helpOption(true);
const o=new Help().visibleOptions(c).find(x=>x.description.startsWith('display help'));
const result=[o?.short??null,o?.long??null,o?.helpGroupHeading??null,o?.description??null],detail=c.helpInformation();""",
            lambda c, g, m: [None] * 4
            if c == "both"
            else [
                None if c == "short" else "-h",
                None if c == "long" else "--help",
                g,
                "display help" if m == "inline" else "display help for command",
            ],
            [
                "return new Command().name('demo').helpInformation().includes('--help');",
                "const c=new Command().option('-h, --host <name>');return new Help().visibleOptions(c).some(x=>x.long==='--help'&&!x.short);",
            ],
        )
    if k == "label":
        return brief(
            k,
            "Help option descriptions include any default and environment information in parentheses in that order. Separate the description from the extra text with a space only when both are present. Show custom defaults verbatim. Do not trim user text.",
            {
                "desc": ["select", "directory", "", " set "],
                "value": ["none", "plain", "custom"],
                "env": [False, True],
            },
            "result is new Help().optionDescription for '-a <arg>'. Default is absent or the string home optionally labeled local. Environment name is ROOT. detail is raw option description.",
            """const o=new Option('-a <arg>',desc);
if(value!=='none')o.default('home',value==='custom'?'local':undefined);
if(env)o.env('ROOT');
const result=new Help().optionDescription(o),detail=o.description;""",
            lambda desc, v, env: label(desc, v, env),
            [
                "return new Help().optionDescription(new Option('-a <val>','config'))==='config';",
                "return new Help().optionDescription(new Option('-a <val>','select').env('NAME'))==='select (env: NAME)';",
            ],
        )
    if k == "setter":
        return brief(
            k,
            "Values and their provenance must correspond to the latest write. A plain setter has no source. Preserve both storage modes and fluent method chaining.",
            {
                "origin": ["none", "cli", "env", "default"],
                "nextWrite": ["plain", "cli", "config"],
                "asProp": [False, True],
                "data": ["ok", 0, False],
            },
            "For key color, do an optional sourced write of 'old' then write data. result is [value, source or null, returned command identity]. detail is opts().",
            """const c=new Command().storeOptionsAsProperties(asProp);
if(origin!=='none')c.setOptionValueWithSource('color','old',origin);
const r=nextWrite==='plain'?c.setOptionValue('color',data):c.setOptionValueWithSource('color',data,nextWrite);
const result=[c.getOptionValue('color'),c.getOptionValueSource('color')??null,r===c],detail=c.opts();""",
            lambda origin, n, a, d: [d, None if n == "plain" else n, True],
            [
                "const c=new Command();return c.setOptionValue('foo','x')===c&&c.getOptionValue('foo')==='x';",
                "const c=new Command();c.setOptionValueWithSource('foo',false,'cli');return c.getOptionValueSource('foo')==='cli';",
            ],
        )
    if k == "storage":
        return brief(
            k,
            "Choose storage mode only before registering any options or assigning any values. Reject late configuration with an Error identifying storeOptionsAsProperties. Return the command on success. Falsy values are assignments too.",
            {
                "registered": [False, True],
                "assigned": ["none", "plain", "env"],
                "data": [0, False, "ok"],
                "enabled": [True, False],
            },
            "Set a value for color if assigned, optionally register --name, then configure. result is 'ok' for fluent success, 'guard' on a named guard, 'other' otherwise. detail is error text or null.",
            """const c=new Command();
if(assigned==='plain') c.setOptionValue('color',data);
if(assigned==='env') c.setOptionValueWithSource('color',data,'env');
if(registered)c.option('--name <s>');
let result,detail=null;
try{ result=c.storeOptionsAsProperties(enabled)===c?'ok':'other';}
catch(e){if(!(e instanceof Error)||!e.message.includes('storeOptionsAsProperties'))throw e;
  result='guard';detail=e.message;}""",
            lambda reg, a, d, b: "guard" if reg or a != "none" else "ok",
            [
                "const c=new Command();return c.storeOptionsAsProperties()===c&&c.setOptionValue('nameX',1).nameX===1;",
                "const c=new Command().option('--test');try{c.storeOptionsAsProperties();return false;}catch(e){return e instanceof Error&&e.message.includes('storeOptionsAsProperties');}",
            ],
        )
    raise ValueError(k)


def label(desc, value, env):
    parts = []
    if value != "none":
        parts.append("default: " + ('"home"' if value == "plain" else "local"))
    if env:
        parts.append("env: ROOT")
    if not parts:
        return desc
    return desc + (" " if desc else "") + "(" + ", ".join(parts) + ")"


def differences(k):
    if k == "compare":
        return brief(
            k,
            "For diffArrays, pass original tokens on the left of every comparator call and replacement tokens on the right. Do not change token order in the reconstructed inputs or mutate the arrays.",
            {
                "before": [[1], [2, 4], [], [1, 2, 3]],
                "after": [[1], [4, 2], [6, 7], [], [2, 3, 4]],
                "ignore": [False, True],
            },
            "Compare using strict equality. When ignore is true, ignore exact repeats in the diagnostic log only. result is [all calls respect side membership, original reconstructed, replacement reconstructed, unmodified inputs]. detail shows up to 4 comparator pairs.",
            """const log=[],a=before.slice(),b=after.slice();
const diff=diffArrays(a,b,{comparator:(x,y)=>{if(!ignore||x!==y)log.push([x,y]);return x===y;}});
const r=removed=>diff.filter(x=>!x[removed]).flatMap(x=>x.value);
const result=[log.every(([x,y])=>before.includes(x)&&after.includes(y)),same(r('added'),before),same(r('removed'),after),same(a,before)&&same(b,after)],detail=log.slice(0,4);""",
            lambda b, a, i: [True] * 4,
            [
                "const r=diffArrays([3],[3]);return r[0].value[0]===3&&r.length===1;",
                "const r=diffArrays([1],[2]);return r.length===2&&r.some(x=>x.added)&&r.some(x=>x.removed);",
            ],
        )
    if k == "callback":
        return brief(
            k,
            "In either callback form diffChars must always return undefined synchronously and deliver the diff exactly once later. Retain the synchronous array API when no callback is supplied. The short-input runner drains zero-delay jobs with microtasks.",
            {
                "before": ["dog", "a", "", "ab"],
                "after": ["cat", "dog", "", "a", "abc"],
                "method": ["object", "direct"],
            },
            "result is [typeof immediate return, callback count, delivery after return, valid reconstruction of inputs]. detail is delivered changes. Observe after 40 microtasks.",
            """let hits=0,post=false,changes=null,done=false;
function cb(d){++hits;post=done;changes=d;}
const x=diffChars(before,after,method==='object'?{callback:cb}:cb);
done=true;
for(let i=0;i<40;i++) await Promise.resolve();
const r=k=>changes.filter(x=>!x[k]).map(x=>x.value).join('');
const result=[typeof x,hits,post,Array.isArray(changes)&&r('added')===before&&r('removed')===after],detail=changes;""",
            lambda b, a, m: ["undefined", 1, True, True],
            [
                "return diffChars('a','ab').some(x=>x.added&&x.value==='b');",
                "let n=0;diffChars('a','b',()=>n++);for(let i=0;i<40;i++)await Promise.resolve();return n===1;",
            ],
        )
    if k == "eof":
        return brief(
            k,
            "Apply a unified patch replacing the final line, including independent no-newline markers on deleted and added lines. The input matches the patch. Preserve the unchanged prefix and produce the exact target text at either fuzz setting.",
            {
                "beforeLF": [True, False],
                "afterLF": [True, False],
                "fuzz": [0, 1],
                "last": ["red", "yellow", "b"],
            },
            "Old text is 'top\\nold' with optional LF. Target is 'top\\n'+last with optional LF. result is applyPatch's returned string or false. detail is the hunk lines.",
            r"""const marker='\\ No newline at end of file';
const detail=[' top','-old',...(beforeLF?[]:[marker]),'+'+last,...(afterLF?[]:[marker])];
const patch='--- a\n+++ b\n@@ -1,2 +1,2 @@\n'+detail.join('\n')+'\n';
const result=applyPatch('top\nold'+(beforeLF?'\n':''),patch,{fuzzFactor:fuzz});""",
            lambda a, b, c, d: "top\n" + d + ("\n" if b else ""),
            [
                r"return applyPatch('x\n','--- a\n+++ b\n@@ -1,1 +1,1 @@\n-x\n+y\n')==='y\n';",
                r"return applyPatch('a\n','--- a\n+++ b\n@@ -1,1 +1,1 @@\n-x\n+y\n')===false;",
            ],
        )
    raise ValueError(k)
