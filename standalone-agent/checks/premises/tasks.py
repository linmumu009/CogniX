"""Visible migration requests, legal input formats and legacy adapters. No evaluation cases."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
import re

from checks.authority.archive import library
from checks.green_review.packages import package
from decision_agent.model import parse_json
from discovery.record import digest
from premise_agent.domain import Job

HERE = Path(__file__).resolve().parent
HOME = HERE.parents[1]
VISIBLE = HERE / "visible.json"


def obj(**fields):
    return {
        "type": "object",
        "properties": {k.rstrip("?"): s for k, s in fields.items()},
        "required": sorted(k for k in fields if not k.endswith("?")),
        "additionalProperties": False,
    }


def seq(items, n=5):
    return {"type": "array", "items": items, "maxItems": n}


def integer(lo, hi):
    return {"type": "integer", "minimum": lo, "maximum": hi}


def txt(n=32, lo=0):
    return {"type": "string", "minLength": lo, "maxLength": n}


def pick(*xs):
    return {"enum": list(xs)}


BOOL = {"type": "boolean"}
SMALL = integer(0, 9)
VAR = pick(True, False, 0, 1, "off", "auto", None, "")
LINE = txt(48)
LABEL = txt(10, 1)
PAD = pick("", " ", "  ", "    ")
VALUE = {"anyOf": [BOOL, integer(-4, 9), txt(9), pick(None)]}
KEY = pick("active", "level", "ui.zoom")
LEAF = obj(**{k + "?": VALUE for k in KEY["enum"]})
ARG = pick("[src]", "<dest>", "[tail...]", "<names...>")
CHUNK = obj(mark=pick("+", "-", "="), value=txt(24))
SIDE = obj(path=LABEL, header=txt(18))


@dataclass(frozen=True)
class Port:
    package: str
    brief: str
    spec: dict
    adapter: str
    inputs: list

    @property
    def legacy(self):
        return "module.exports = function run(x) {\n" + self.adapter.strip() + "\n};\n"

    @property
    def authority(self):
        return digest(
            [
                "return-and-preserve-argument-v1",
                self.spec,
                self.legacy,
                build(self.package, self.legacy),
            ]
        )

    def ticket(self, examples):
        return Job(
            self.package + " replacement. " + self.brief,
            self.spec,
            examples,
            self.legacy,
            self.authority,
        )


@lru_cache(None)
def build(name, legacy):
    """Only statically reachable vendor modules, in an independent reference VM."""
    modules = library() if name == "jsonc-parser" else package(name)
    result = {"run.js": legacy}
    work = [legacy]
    while work:
        for dep in re.findall(r"""\brequire\(['"]([^'"]+)['"]\)""", work.pop()):
            if dep in modules and dep not in result:
                result[dep] = modules[dep]
                work.append(modules[dep])
    return result


def data(names, *rows):
    return [dict(zip(names.split(), a, strict=True)) for a in rows]


PORTS = {
    "group": Port(
        "commander",
        "Generate help groups as [label, visible row indexes] in registration order. Include empty groups and append previously unseen visible groups in their order of appearance.",
        obj(registered=seq(LABEL), visible=seq(LABEL)),
        """
    const {Help}=require('help.js')
    const rows=xs=>xs.map((g,i)=>({g,i}))
    return [...new Help().groupItems(rows(x.registered),rows(x.visible),v=>v.g)]
      .map(([g,members])=>[g,members.map(v=>v.i)])
    """,
        data(
            "registered visible",
            (["main", "net"], ["main", "net"]),
            ([], []),
            (["io"], ["io"]),
            (["help", "help", "opts"], ["help", "help", "opts"]),
        ),
    ),
    "origin": Port(
        "commander",
        "Infer whether a flag could have produced a recorded value. A lone option always qualifies. For a positive/negative pair match the negative preset strictly (false if unspecified).",
        obj(paired=BOOL, negative=BOOL, value=VAR, **{"preset?": VAR}),
        """
    const {Option,DualOptions}=require('option.js')
    const a=new Option('--color'), b=new Option('--no-color')
    if ('preset' in x) b.preset(x.preset)
    const target=x.negative?b:a
    return new DualOptions(x.paired?[a,b]:[target]).valueFromOption(x.value,target)
    """,
        [
            *data(
                "paired negative value",
                (True, False, True),
                (False, True, True),
                (True, True, False),
                (True, False, False),
            ),
            {"paired": True, "negative": True, "value": "off", "preset": "off"},
        ],
    ),
    "term": Port(
        "commander",
        "Render a subcommand term, including its first nonempty alias (if any), options indication and registered arguments. Keep argument order and variadic markers.",
        obj(name=LABEL, aliases=seq(LABEL, 3), flags=BOOL, args=seq(ARG, 3)),
        """
    const {Help}=require('help.js'),{Argument}=require('argument.js')
    return new Help().subcommandTerm({_name:x.name,_aliases:x.aliases,
      options:x.flags?[{}]:[],registeredArguments:x.args.map(a=>new Argument(a))})
    """,
        data(
            "name aliases flags args",
            ("add", ["a"], True, ["<dest>"]),
            ("show", [], False, []),
            ("move", ["m", "mv"], True, ["[src]", "[tail...]"]),
            ("ls", [], False, ["<names...>"]),
        ),
    ),
    "xml": Port(
        "diff",
        "Encode edits as escaped text with <ins> and <del> wrappers for plus and minus. Equals is unchanged text. Use the upstream XML escaping for ampersands, angle brackets and double quotes.",
        obj(changes=seq(CHUNK)),
        """
    const {convertChangesToXML}=require('convert/xml.js')
    return convertChangesToXML(x.changes.map(c=>({
      value:c.value,added:c.mark==='+',removed:c.mark==='-'})))
    """,
        [
            {"changes": [{"mark": k, "value": v} for k, v in z]}
            for z in [[], [("+", "<&")], [("-", "old"), ("+", "new")], [("=", 'a > "b')]]
        ],
    ),
    "radius": Port(
        "diff",
        "Enumerate candidate offsets for a patch. Coordinates start at zero. The proposed position has left slots before it and right slots after it. Exclude the proposal itself, try nearest first and prefer forward on ties.",
        obj(left=SMALL, right=SMALL),
        """
    const next=require('util/distance-iterator.js').default(x.left,0,x.left+x.right)
    const order=[]
    for(let n=next();n!==undefined;n=next()) order.push(n)
    return order
    """,
        data("left right", (1, 1), (2, 2), (0, 0), (4, 4)),
    ),
    "headers": Port(
        "diff",
        "Reverse a file-only patch. Return the complete reversed patch metadata and empty hunks. Both file names and header strings are opaque.",
        obj(before=SIDE, after=SIDE),
        """
    const {reversePatch}=require('patch/reverse.js')
    return reversePatch({oldFileName:x.before.path,oldHeader:x.before.header,
      newFileName:x.after.path,newHeader:x.after.header,hunks:[]})
    """,
        [
            {k: {"path": v, "header": v} for k, v in zip(("before", "after"), a, strict=True)}
            for a in (("a", "b"), ("main", "main"), ("x.txt", "y.txt"), ("src/a", "lib/a"))
        ],
    ),
    "attach": Port(
        "yaml",
        "Return just the suffix to append for an already-formatted YAML comment. Preserve upstream line breaks, indentation and spacing, including blank lines.",
        obj(text=LINE, note=LINE, indent=PAD),
        """
    const {lineComment}=require('stringify/stringifyComment.js')
    return lineComment(x.text,x.indent,x.note)
    """,
        data(
            "text note indent",
            ("k: v", "# a", " "),
            ("x ", "# b", ""),
            ("x\n", "# h\n# i", "  "),
            ("y\n", "# c\n# d", " "),
        ),
    ),
    "anchor": Port(
        "yaml",
        "Find the first unused anchor with the supplied prefix and a positive decimal suffix. Existing names are passed verbatim.",
        obj(prefix=LABEL, used=seq(LABEL, 6)),
        """
    return require('doc/anchors.js').findNewAnchor(x.prefix,new Set(x.used))
    """,
        data(
            "prefix used", ("a", ["a1"]), ("x", []), ("r", ["r2", "r1"]), ("z", ["z1", "z2", "z3"])
        ),
    ),
    "reviver": Port(
        "yaml",
        "Apply the deletion reviver to each array entry matching skip by strict equality. Return the revived length and its enumerable [index string,value] entries, including the original index of each survivor.",
        obj(values=seq(VALUE, 7), skip=VALUE),
        """
    const {applyReviver}=require('doc/applyReviver.js')
    const copy=x.values.slice()
    const z=applyReviver((key,v)=>v===x.skip?undefined:v,{'':copy},'',copy)
    return {length:z.length,entries:Object.entries(z)}
    """,
        data(
            "values skip",
            ([2, 3], 1),
            ([False, True], None),
            ([], 0),
            (["x", "x"], "y"),
            ([2, 4, 1], 1),
        ),
    ),
    "cursor": Port(
        "jsonc-parser",
        "Identify the deepest syntax node at offset at in a compact array of single digits. Return its type and start, or null outside. Use the specified right endpoint convention.",
        obj(values=seq(SMALL, 6), at=integer(0, 15), inclusive=BOOL),
        """
    const p=require('main.js'), tree=p.parseTree(JSON.stringify(x.values))
    const node=p.findNodeAtOffset(tree,x.at,x.inclusive)
    return node?[node.type,node.offset]:null
    """,
        data(
            "values at inclusive",
            ([1, 2], 1, True),
            ([], 0, False),
            ([4], 2, False),
            ([1, 3, 5], 3, True),
            ([7], 6, False),
        ),
    ),
    "insert": Port(
        "jsonc-parser",
        "Return the resulting array after a JSONC modify operation. Support insert and replace as requested. An index beyond the end appends and -1 means append.",
        obj(items=seq(VALUE), at=integer(-1, 7), put=VALUE, insert=BOOL),
        """
    const p=require('main.js'), s=JSON.stringify(x.items)
    const edits=p.modify(s,[x.at],x.put,{isArrayInsertion:x.insert})
    return JSON.parse(p.applyEdits(s,edits))
    """,
        data(
            "items at put insert",
            ([1, 2], 0, 7, False),
            ([False], 0, True, False),
            ([], 0, "p", True),
            ([0], 1, None, True),
        ),
    ),
    "lookup": Port(
        "jsonc-parser",
        "Read a value at the two-part location inside doc. Only a missing location returns fallback. Keys are literal. Do not reparse a key as a dotted path.",
        obj(
            doc=obj(**{"ui?": LEAF, "cfg?": LEAF}),
            section=pick("ui", "cfg"),
            key=KEY,
            fallback=VALUE,
        ),
        """
    const p=require('main.js')
    const z=p.findNodeAtLocation(p.parseTree(JSON.stringify(x.doc)),[x.section,x.key])
    return z?p.getNodeValue(z):x.fallback
    """,
        data(
            "doc section key fallback",
            ({"ui": {"active": True}}, "ui", "active", False),
            ({"cfg": {"level": 3}}, "cfg", "level", 0),
            ({"cfg": {}}, "cfg", "active", "unset"),
            ({"ui": {"ui.zoom": 1}}, "ui", "ui.zoom", 2),
        ),
    ),
    "wrap": Port(
        "commander",
        "Port Help.boxWrap using JS string length for display width. Keep lines narrower than min unchanged when the wrap width is too small. Preserve source lines, indent and in-line whitespace. Break between words; trim leading whitespace at a new wrap. Never split a word.",
        obj(text=LINE, width=integer(1, 20), min=integer(1, 12)),
        """
    const h=new (require('help.js').Help)()
    h.minWidthToWrap=x.min
    h.displayWidth=s=>s.length
    return h.boxWrap(x.text,x.width)
    """,
        data(
            "text width min",
            ("a b c d", 3, 2),
            ("one two", 3, 5),
            ("  page\n  next", 6, 1),
            ("a   bb", 5, 2),
        ),
    ),
    "split": Port(
        "diff",
        "Return upstream line tokens, preserving line separators (LF and CRLF). Optionally emit each separator as a distinct token and optionally strip the CR of a CRLF. Retain empty lines.",
        obj(text=LINE, separate=BOOL, strip=BOOL),
        """
    return require('diff/line.js').tokenize(x.text,{newlineIsToken:x.separate,stripTrailingCr:x.strip})
    """,
        data(
            "text separate strip",
            ("a\nb", False, False),
            ("a\r\n", True, True),
            ("a\n\nb", True, False),
            ("abc", False, True),
        ),
    ),
    "fold": Port(
        "yaml",
        "Port YAML flow-mode folding with minContentWidth=0. Preserve unbreakable words, use eligible spaces for folds, account for indentation including the first line's occupied columns and respect the library's overflow behavior.",
        obj(text=LINE, indent=PAD, width=integer(3, 18), offset=integer(0, 12)),
        """
    return require('stringify/foldFlowLines.js').foldFlowLines(x.text,x.indent,'flow',
      {indentAtStart:x.offset,lineWidth:x.width,minContentWidth:0})
    """,
        data(
            "text indent width offset",
            ("a bb ccc", " ", 5, 1),
            ("abc", "", 8, 0),
            ("one two three", "  ", 9, 2),
            ("longword", "", 5, 0),
        ),
    ),
    "strip": Port(
        "jsonc-parser",
        "Remove JSONC line and block comments in an editor text fragment. Keep quoted strings. When pad is true replace comment characters by spaces. Match the upstream scanner even for partial fragments.",
        obj(text=txt(80), pad=BOOL),
        """
    return require('main.js').stripComments(x.text,x.pad?' ':undefined)
    """,
        data(
            "text pad",
            ('{"a":1// test\n}', False),
            ("1/* test */", True),
            ('"a//b"', False),
            ("", True),
        ),
    ),
}
PAIRS = tuple(PORTS)[:12]


@lru_cache(None)
def get(key):
    rows = parse_json(VISIBLE.read_text("utf8"))
    return PORTS[key].ticket(rows[key])
