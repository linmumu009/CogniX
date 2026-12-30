"""Tickets framed as ports of local capabilities, with a public prior and later upstream oracle."""

from __future__ import annotations
from functools import lru_cache
from checks.engineering.ledger import check
from checks.responsibility.corpus import Ticket
from . import source, runtime

# The old helper is outside the class and therefore not included by the method extractor.
PARENTS = """function getCommandAndParents(startCommand) {
  const result = [];
  for (let command = startCommand; command; command = command.parent) {
    result.push(command);
  }
  return result;
}
"""
SPLIT = " @@/);"
ADAPTED = " @@/).map((s,i)=>(i===2||i===4)&&s==='undefined'?undefined:s);"


def version(k, label):
    f = source.files(k, label)
    if k == "source" and label == "before":
        f["source.js"] = PARENTS + f["source.js"]
    if k == "parse":
        check(f["parse.js"].count(SPLIT) == 1, "unrecognized capture")
        f["parse.js"] = f["parse.js"].replace(SPLIT, ADAPTED)
    return f


def paired(k, fault):
    return version(k, "submitted" if fault else "corrected")


def ticket(k, request, context, fixture, visible, extra, blind):
    def add(items):
        return {name: fixture + "\n" + code for name, code in items.items()}

    return Ticket(
        request,
        version(k, "before"),
        context
        + "\nThe original suite has its own read-only assertion helpers and package caller. For new probes use only the listed editable module and local fixtures.",
        {**add(visible), runtime.PRIOR: runtime.suite(k, False)},
        add(extra),
        {**add(blind), runtime.LATER: runtime.suite(k, True)},
    )


def array():
    return ticket(
        "array",
        "The array differ must not alias the caller's input arrays in tokenize or join. Keep all entries in order, compare by strict equality, preserve element identity and keep the existing synchronous diff format.",
        """The imported Diff class first runs this.removeEmpty(this.tokenize(input)) on both arrays. Its inherited removeEmpty(array) retains only truthy entries. During final assembly it uses this.join(slice) to build each component. The read-only engine is available through the existing import.""",
        """const {arrayDiff:a,diffArrays:d}=load('array.js');
const x={},y={},l=[x,y],r=[x];""",
        {
            "copies": "return a.tokenize(l)!==l&&a.join(l)!==l&&a.tokenize(l)[0]===x;",
            "order": "const out=d(l,r);return out.length===2&&out[1].removed&&out[1].value[0]===y&&l.length===2;",
        },
        {
            "empty": "const q=d([],[]);return q.length===1&&q[0].count===0&&same(q[0].value,[]);",
            "frozen": "return d(Object.freeze(l),Object.freeze(r))[0].value[0]===x;",
            "primitives": "return d([1,0,2],[1,0,2])[0].count===3;",
            "duplicate": "return d([x,x,x],[x,x])[1].removed===true;",
        },
        {
            "mixed": "return same(d(['',false,null],['',false,null])[0].value,['',false,null]);",
            "identity": "return d([{k:1}],[{k:1}]).length===2&&a.join(r)[0]===x;",
        },
    )


def json_change():
    return ticket(
        "json",
        "Add a stringifyReplacer function option to diffJson. Match JSON.stringify's replacer behavior for ordinary acyclic data. Keep deterministic sorted object keys, the default undefinedReplacement behavior and the raw string fast path.",
        """The read-only base calls jsonDiff.castInput(value, options) on each side then runs the line diff. Clients pass callbacks (key, value) => transformedValue. The public surface includes diffJson, jsonDiff and canonicalize.""",
        """const {jsonDiff:j,diffJson:d,canonicalize:c}=load('json.js');
const render=(v,fn)=>j.castInput(v,fn?{stringifyReplacer:fn}:{});""",
        {
            "convert": """return render({a:/xy/},(k,v)=>v instanceof RegExp?String(v):v)===JSON.stringify({a:'/xy/'},null,2);""",
            "sort": """return render({b:2,a:1})===JSON.stringify({a:1,b:2},null,2);""",
        },
        {
            "empty": "return render({})==='{}'&&render([])==='[]';",
            "strip": "return render({a:2,b:3},(k,v)=>k==='a'?undefined:v)===render({b:3});",
            "fallback": "return j.castInput({a:undefined},{undefinedReplacement:7})===render({a:7});",
            "raw": "return render(' abc ',()=>null)===' abc ';",
        },
        {
            "path": "let seen=[];render({a:[1]},(k,v)=>{seen.push(k);return v;});return same(seen,['','a','0']);",
            "value": "return render({n:1},(k,v)=>typeof v==='number'?v+1:v)===render({n:2});",
        },
    )


def word():
    return ticket(
        "word",
        "Change wordDiff.tokenize so every word or punctuation token includes its leading and trailing whitespace. Adjacent tokens share separating whitespace. Preserve word boundaries, including extended Latin text. All-whitespace input is a single token.",
        "This slice exports wordDiff.tokenize(text) only. A caller reconstructs text by removing leading whitespace on every token after the first, then concatenating all tokens.",
        "const tok=s=>load('word.js').wordDiff.tokenize(s);",
        {
            "overlap": "return same(tok('  ab c! '),['  ab ',' c','! ']);",
            "tabs": r"return same(tok('a\tb'),['a\t','\tb']);",
        },
        {
            "spaces": r"return same(tok('  \t'),['  \t']);",
            "names": "return same(tok('áé-über'),['áé','-','über']);",
            "id": "return same(tok('v2 beta'),['v2 ',' beta']);",
            "restore": r"const x='  a ,\n b.';return tok(x).map((v,i)=>i?v.trimStart():v).join('')===x;",
        },
        {
            "underscore": "return same(tok('x_y'),['x_y']);",
            "year": "return same(tok('abc 2021-22'),['abc ',' 2021','-','22']);",
        },
    )


def parse():
    return ticket(
        "parse",
        "Use LF lines for unified patch input and stop emitting linedelimiters. Keep hunk positions, counts, headers and no-newline markers. Parse each hunk to its declared extent. For invalid body lines include both the hunk's line number and the offending line in the error.",
        "Consumers call parsePatch(text) and display the message on malformed input. The capture normalization on the header split works around a VM quirk with omitted counts.",
        r"""const p=load('parse.js').parsePatch;
const h='@@ -1,1 +1,1 @@\n-a\n+b';""",
        {
            "shape": "return same(p(h)[0].hunks[0],{oldStart:1,oldLines:1,newStart:1,newLines:1,lines:['-a','+b']});",
            "pair": r"return p(h+'\n'+h)[0].hunks.length===2;",
        },
        {
            "empty": "return same(p(''),[{hunks:[]}]);",
            "counts": r"return rejects(()=>p('@@ -1,3 +1,3 @@\n some'));",
            "labels": r"const f=p('--- a\tone\n+++ b\ttwo\n'+h)[0];return f.oldFileName==='a'&&f.newHeader==='two';",
            "one": r"return p('@@ -3 +4 @@\n ok')[0].hunks[0].newLines===1;",
        },
        {
            "diagnostic": r"try{p('@@ -1,2 +1,2 @@\n a\nwrong');return false;}catch(e){return e.message.includes('wrong')&&e.message.includes('1');}",
            "markers": r"return p(h+'\n\\ No newline at end of file')[0].hunks[0].lines.length===3;",
        },
    )


def negative():
    return ticket(
        "negative",
        "Allow negative decimal numbers, including optional fractional and scientific notation, to be consumed as arguments. Do not do this if a digit is an option in the current command or an ancestor. Keep rejecting malformed numeric text.",
        "The parser calls command.negativeNumberArg(arg) only for tokens of length >1 starting with a hyphen. Each command's options may have a short flag such as '-a'. Return a boolean.",
        """const {Command:C}=load('negative.js');
const ok=(s,c=new C())=>c.negativeNumberArg(s);
const digit=new C(null,[{short:'-3'}]);""",
        {
            "integer": "return ok('-42')&&!ok('-xx');",
            "exponent": "return ok('-.5e+2')&&!ok('-1.5',digit);",
        },
        {
            "decimal": "return ok('-.12')&&ok('-0');",
            "trailing": "return !ok('-2.3x')&&!ok('-1e-');",
            "parent": "return !ok('-4',new C(digit));",
            "letter": "return ok('-3e-5',new C(null,[{short:'-q'}]));",
        },
        {
            "upper": "return ok('-.8E-2')&&ok('-42E+4');",
            "override": "return !ok('-1E8',new C(new C(digit)));",
        },
    )


def source_option():
    return ticket(
        "source",
        "Add Command.getOptionValueSourceWithGlobals(key). Return the source associated with the winning value in optsWithGlobals, across all ancestors. Keep local value/source access unchanged.",
        """Callers pair sub.optsWithGlobals()[key] with sub.getOptionValueSourceWithGlobals(key). Values may come from command defaults or local setters. A new Command(parent) is a subcommand.""",
        """const {Command:C}=load('source.js');
const a=new C(),b=new C(a),c=new C(b);
const src=(p,k='x')=>p.getOptionValueSourceWithGlobals(k);
const put=(p,v,s)=>p.setOptionValueWithSource('x',v,s);""",
        {
            "parent": "put(b,2,'cli');return src(c)==='cli'&&c.optsWithGlobals().x===2;",
            "winner": "put(c,1,'config');put(a,3,'env');return src(c)==='env'&&c.getOptionValueSource('x')==='config';",
        },
        {
            "missing": "return src(a)===undefined&&src(c)===undefined;",
            "two": "put(c,1,'cli');b.setOptionValue('y',2);return src(c)==='cli';",
            "zero": "put(b,0,'default');put(c,3,'env');return c.optsWithGlobals().x===0&&src(c)==='default';",
            "order": "put(b,4,'env');put(a,5,'config');return src(c)==='config';",
        },
        {
            "programmatic": "put(c,'old','cli');b.setOptionValue('x','updated');return src(c)===undefined&&c.optsWithGlobals().x==='updated';",
            "overwritten": "put(c,1,'cli');put(a,2,'env');a.setOptionValue('x',3);return src(c)===undefined;",
        },
    )


def output():
    return ticket(
        "output",
        "Add a chainable copyInheritedSettings(sourceCommand) to Command. A new subcommand should inherit the parent's output configuration and accept its own overrides. Keep the getter, partial updates and command-local configuration semantics.",
        "A caller creates a child with parent.createCommand(name), calls child.copyInheritedSettings(parent), then uses configureOutput({getOutHelpWidth:fn}) for that child. Other commands may continue to use the parent.",
        """const {Command:C}=load('output.js');
const a=new C('top'),b=a.createCommand('sub'); const get=c=>c.configureOutput();
const set=(c,n)=>c.configureOutput({getOutHelpWidth:()=>n});""",
        {
            "inherits": "set(a,80);return b.copyInheritedSettings(a)===b&&get(b).getOutHelpWidth()===80;",
            "setting": "return set(b,42)===b&&get(b).getOutHelpWidth()===42;",
        },
        {
            "partial": "set(a,30);a.configureOutput({writeErr:()=>7});return get(a).getOutHelpWidth()===30&&get(a).writeErr()===7;",
            "parent": "set(a,34);b.copyInheritedSettings(a);set(b,15);return get(a).getOutHelpWidth()===34;",
            "chain": "set(a,80);const c=new C();b.copyInheritedSettings(a);c.copyInheritedSettings(b);return get(c).getOutHelpWidth()===80;",
            "independent": "set(a,1);set(b,2);return get(a).getOutHelpWidth()===1&&get(b).getOutHelpWidth()===2;",
        },
        {
            "reverse": "set(a,70);b.copyInheritedSettings(a);set(a,80);return get(b).getOutHelpWidth()===70;",
            "siblings": "set(a,9);b.copyInheritedSettings(a);const c=new C();c.copyInheritedSettings(a);set(b,22);return get(c).getOutHelpWidth()===9;",
        },
    )


def fold():
    return ticket(
        "fold",
        "Fix foldFlowLines in block mode so wrapping resumes on normally indented lines after a newline, while more-indented lines are preserved. Respect a positive lineWidth where there are spaces to break on. Retain the existing flow, quoted and disabled-width behavior.",
        """The YAML writer passes an indent string and optional lineWidth (default 80) and minContentWidth (default 20). The latter allows highly indented lines to stretch. It uses 'block' for folded block text. onFold is called once if folding occurs.""",
        r"""const fold=load('fold.js').foldFlowLines;
const input='abc def ghi\n  abc def ghi jkl mno pqr stu\n    indented text here longer than a line\n  abc def ghi jkl mno pqr stu';""",
        {
            "multiline": r"return fold(input,'  ','block',{lineWidth:13,minContentWidth:2})==='abc def ghi\n  abc def ghi\n  jkl mno pqr\n  stu\n    indented text here longer than a line\n  abc def ghi\n  jkl mno pqr\n  stu';",
            "short": "return fold('short','','block',{})==='short';",
        },
        {
            "disabled": "return [0,-1].every(lineWidth=>fold(input,'','flow',{lineWidth})===input);",
            "callback": "let n=0;fold('aa bb cc dd ee','','flow',{lineWidth:5,minContentWidth:1,onFold:()=>n++});return n===1;",
            "single": "return fold('token','','block',{lineWidth:2,minContentWidth:0})==='token';",
            "narrow": r"return fold('hello there hello there','','block',{lineWidth:12,minContentWidth:0})==='hello there\nhello there';",
        },
        {
            "below": r"return fold('test test test test test','','block',{indentAtStart:0,lineWidth:18,minContentWidth:20})==='test test test\ntest test';",
            "empty": "return fold('','','flow',{lineWidth:8})==='';",
        },
    )


@lru_cache(None)
def get(k):
    create = {
        "array": array,
        "json": json_change,
        "word": word,
        "parse": parse,
        "source": source_option,
        "negative": negative,
        "output": output,
        "fold": fold,
    }
    return create[k]()
