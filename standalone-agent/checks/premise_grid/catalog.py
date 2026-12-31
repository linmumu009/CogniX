"""Bounded clients of real library APIs. Prior observations are the only visible answers."""

from functools import lru_cache
from premise_finite import domain
from pathlib import Path

from checks.engineering.ledger import check
from checks.premises.tasks import Port, obj, pick
from decision_agent.model import parse_json
from discovery.record import digest, encode

HERE = Path(__file__).resolve().parent
VISIBLE = HERE / "examples.json"
REFERENCE = HERE / "reference.json"
PORTS = {}
NUMBER = 6
YES = [False, True]


def add(key, package, brief, adapter, **fields):
    spec = obj(**{k: pick(*v) for k, v in fields.items()})
    pts = domain(spec)
    check(key not in PORTS and 40 <= len(pts) <= 240, "unexpected grid " + key)
    check(len(set(map(encode, pts))) == len(pts), "duplicate inputs")
    # No dependence on responses, problems or code. No designated defective version.
    examples = sorted(pts, key=lambda p: digest(["examples", key, p]))[:NUMBER]
    PORTS[key] = Port(package, brief, spec, adapter, examples)


@lru_cache(None)
def get(key):
    return PORTS[key].ticket(parse_json(VISIBLE.read_text("utf8"))[key])


add(
    "flags",
    "commander",
    "Render the option description in help, with these default, preset and environment settings. Keep the original display conventions for boolean, negated, required and optional value flags.",
    """
    const {Help}=require('help.js'), {Option}=require('option.js')
    const o=new Option(x.flag,x.body)
    o.default(x.value)
    if(x.preset)o.preset('fast')
    if(x.env)o.env('APP_MODE')
    return new Help().optionDescription(o)
    """,
    flag=["--mode", "--no-mode", "--mode <type>", "--mode [type]"],
    body=["mode", ""],
    value=[False, True, 0, "auto"],
    preset=YES,
    env=YES,
)

add(
    "helpflag",
    "commander",
    "Return visible option flags in order, accounting for hidden options and any conflicts with the built-in help flags.",
    """
    const {Help}=require('help.js'), {Option}=require('option.js')
    const options=[new Option(x.user).hideHelp(x.hide), new Option('--other')]
    const help=new Option(x.help).hideHelp(x.quiet)
    return new Help().visibleOptions({
      options, _getHelpOption:()=>help, _findOption:f=>options.find(o=>o.is(f)),
      createOption:(f,d)=>new Option(f,d)
    }).map(o=>o.flags)
    """,
    user=["-h, --home", "-u, --help", "-h, --help", "-u, --usage", "--home"],
    hide=YES,
    help=["-h, --help", "-h", "--help"],
    quiet=YES,
)

add(
    "hint",
    "commander",
    "Return Commander's exact short suggestion for an unknown command or long flag. Consider edit distance, duplicates, ties and dissimilar choices.",
    """
    const {suggestSimilar}=require('suggestSimilar.js')
    const flag=s=>x.option?'--'+s:s
    return suggestSimilar(flag(x.word),x.choices.split(',').map(flag))
    """,
    word=["chek", "instal", "car", "t", "shwo", "cheack", "list", "cats"],
    option=YES,
    choices=[
        "check,chess,check",
        "install,init",
        "tar,bar,cat",
        "t,to",
        "show,shop",
        "cast,cats,car",
    ],
)

add(
    "arghelp",
    "commander",
    "Render arguments as pairs of name and description for the help page. Use the older description map as fallback and respect the library's visibility rule.",
    """
    const {Help}=require('help.js'), {Argument}=require('argument.js')
    const args=[new Argument('<from>',x.first),new Argument('[to]',x.second)]
    const cmd={registeredArguments:args,_argsDescription:x.legacy?{from:x.a,to:x.b}:undefined}
    return new Help().visibleArguments(cmd).map(o=>[o.name(),o.description])
    """,
    first=["", "src", "from"],
    second=["", "dest"],
    legacy=YES,
    a=["", "in"],
    b=["", "out", "result"],
)

add(
    "ending",
    "diff",
    "Classify unified patch hunk lines as Unix and Windows using jsdiff. The optional final metadata line belongs to the immediately preceding line.",
    r"""
    const {isUnix,isWin}=require('patch/line-endings.js')
    const lines=[x.a,x.b,x.c]
    if(x.mark)lines.push('\\ No newline at end of file')
    const patch={hunks:[{lines}]}
    return [isUnix(patch),isWin(patch)]
    """,
    a=[" a", " a\r", "-a\r"],
    b=["-b", "-b\r", " b\r", " b"],
    c=["+c", "+c\r", " c", " c\r"],
    mark=YES,
)

add(
    "letters",
    "diff",
    "Return a compact character edit script from old to new. Use jsdiff's choice of shortest edits, grouping, Unicode handling and case options.",
    """
    const {diffChars}=require('diff/character.js')
    return diffChars(x.before,x.after,{ignoreCase:x.fold,oneChangePerToken:x.singles})
      .map(t=>[t.added?'+':t.removed?'-':'=',t.value])
    """,
    before=["ab", "aba", "Ax", "", "a🌳"],
    after=["ba", "ab", "AB", "aa", "a🌲", ""],
    fold=YES,
    singles=YES,
)

add(
    "lines",
    "diff",
    "Compute the edit distance in lines as the number of inserted plus removed lines, with jsdiff's whitespace and final newline settings.",
    """
    const {diffLines}=require('diff/line.js')
    return diffLines(x.old,x.next,{ignoreWhitespace:x.trim,ignoreNewlineAtEof:x.eof})
      .reduce((n,c)=>n+(c.added||c.removed?c.count:0),0)
    """,
    old=["x", " x \n", "x\r\n", "x\ny\n", ""],
    next=["x", "x\n", " x", "x\ny", "y\n", ""],
    trim=YES,
    eof=YES,
)

add(
    "dmp",
    "diff",
    "Convert a change log to diff-match-patch tuples. Return exact output including empty changes and handling of simultaneous flags.",
    """
    const {convertChangesToDMP}=require('convert/dmp.js')
    const make=(mark,value)=>({value,added:mark.includes('+'),removed:mark.includes('-')})
    return convertChangesToDMP([make(x.first,x.a),make(x.second,x.b)])
    """,
    first=["+", "-", "=", "+-"],
    second=["+", "-", "=", "+-"],
    a=["", "a", "ab"],
    b=["", "b"],
)

add(
    "number",
    "yaml",
    "Serialize a YAML numeric scalar. Match the handling of a negative zero, string format selector, decimal padding and explicit YAML type.",
    """
    const {stringifyNumber}=require('stringify/stringifyNumber.js')
    return stringifyNumber({value:x.text==='-0'?-0:Number(x.text),format:x.format,
      minFractionDigits:x.digits,tag:x.tag?'tag:yaml.org,2002:'+x.tag:undefined})
    """,
    text=["-0", "0", "5", "-1.2", "3.125", "1e-8"],
    format=["", "HEX"],
    digits=[0, 1, 3],
    tag=["", "float", "int"],
)

add(
    "tag",
    "yaml",
    "Serialize a tag URI using the default and custom YAML directive handles. Respect library escaping and fallbacks when no prefix matches.",
    """
    const {Directives}=require('doc/directives.js')
    const d=new Directives(undefined,x.custom?{'!app!':'tag:ex.org:'}:{})
    return d.tagString(x.prefix+x.suffix)
    """,
    prefix=["tag:yaml.org,2002:", "tag:ex.org:", "!", "local:"],
    suffix=["str", "a,b", "a!b", "[A]", "x{a}", "z/1", "key:value", ""],
    custom=YES,
)

add(
    "position",
    "yaml",
    "Map a source offset to the YAML parser's line and column. The line starts come from a partial index and may not yet include an entry for the first line.",
    """
    const {LineCounter}=require('parse/line-counter.js')
    const c=new LineCounter()
    if(x.first)c.addNewLine(0)
    for(const n of x.breaks.split(',')) if(n)c.addNewLine(Number(n))
    return c.linePos(x.offset)
    """,
    first=YES,
    breaks=["", "2", "3,6", "2,4,7"],
    offset=list(range(10)),
)

add(
    "margin",
    "yaml",
    "Format a raw comment for an indented YAML line. Run comment formatting before indentation; keep blank lines and any special treatment of a line containing a single space.",
    r"""
    const {stringifyComment,indentComment}=require('stringify/stringifyComment.js')
    return indentComment(stringifyComment(x.head+'\n'+x.tail),x.indent)
    """,
    head=["", " ", " a", "text", "  "],
    tail=["x", "", " ", "\n", "  "],
    indent=["", " ", "  "],
)

add(
    "scanner",
    "jsonc-parser",
    "Use the scanner on one short JSONC fragment. Return the number of non-EOF tokens and the count carrying scan errors, respecting the skip-trivia switch. Ignore parser-level errors.",
    r"""
    const {createScanner,SyntaxKind}=require('main.js')
    const s=createScanner(x.head+x.tail,x.skip)
    let n=0, errors=0
    while(s.scan()!==SyntaxKind.EOF){n++;if(s.getTokenError()!==0)errors++}
    return [n,errors]
    """,
    head=["1", "// x", "/* ", "[ ", "true", '"s', " "],
    tail=["", " \n", "2", "*/", '"', "//t"],
    skip=YES,
)

add(
    "trailing",
    "jsonc-parser",
    "Return whether an array text parses with no JSONC diagnostics. Match allowTrailingComma and disallowComments as well as the grammar.",
    """
    const {parse}=require('main.js')
    const errors=[]
    parse('['+x.items+x.suffix+']',errors,{allowTrailingComma:x.comma,disallowComments:x.strict})
    return errors.length===0
    """,
    items=["", "1", "true,null", "1,", "0 1", "/*a*/2"],
    suffix=["", ",", " /*z*/", ",/*t*/", "//x\n"],
    comma=YES,
    strict=YES,
)

add(
    "offset",
    "jsonc-parser",
    "Locate the deepest syntax node in a valid, compact document by UTF-16 offset. Return its type, offset and length, or null. Honor inclusion of the right edge.",
    """
    const {parseTree,findNodeAtOffset}=require('main.js')
    const n=findNodeAtOffset(parseTree(x.source),x.offset,x.right)
    return n?[n.type,n.offset,n.length]:null
    """,
    source=['{"a":0}', "[1,2]", "[1, 2]", '{"b":[]}', "null"],
    offset=list(range(10)),
    right=YES,
)

add(
    "pretty",
    "jsonc-parser",
    "Format a compact valid JSON document using library defaults and these indentation, end-of-line and trailing newline choices. Return the entire edited text.",
    r"""
    const {format,applyEdits}=require('main.js')
    const edits=format(x.doc,undefined,{tabSize:x.width,insertSpaces:x.spaces,
      eol:x.windows?'\r\n':'\n',insertFinalNewline:x.final})
    return applyEdits(x.doc,edits)
    """,
    doc=['{"a":1}', "[null,0]", '["x",[]]', '{"k":{"v":true}}', "[]", "{}"],
    width=[1, 2, 4],
    spaces=YES,
    windows=YES,
    final=YES,
)
