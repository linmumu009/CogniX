"""Independent held-out regression excerpts. Never imported by the decision policy."""
from __future__ import annotations
from .callers import prelude
from .source import snapshots, HERE

COUNT = {"decimal": 18, "heading": 2, "address": 2, "float": 2, "eof": 4}


def suite(k):
    source = "\n".join("{\n" + part["code"] + "\n}" for part in snapshots()[k]["after"]["excerpts"])
    extras = ""
    if k == "decimal":
        source = "for(const version of ['1.1','1.2'])" + source.replace("<YAML.Scalar, false>", "")
    if k == "clock":
        source = source.replace("<YAMLMap<Scalar, Scalar>>", "").replace(
            "item.value!.", "item.value."
        )
    if k == "pair":
        extras = r"""function source([src]) {
  const lines=src.split('\n').slice(1,-1);
  const n=Math.min(...lines.filter(x=>x.trim()).map(x=>x.search(/\S/)));
  return lines.map(x=>x.slice(n)).join('\n');
}
"""
    if k == "address":
        # Run the exact table inputs and checks without spawning a debugger or a process.
        extras = """
const process={execArgv:[]};
function makeSpies(){return {spawnSpy:process};}
function makeProgram(){return {parse(){process.recorded=bump(process.execArgv);}};}
function extractMockExecArgs(spy){return spy.recorded;}
"""
    return (
        prelude(k)
        + (HERE / "assert.js").read_text("utf8")
        + extras
        + source
        + "\nreturn confirmed("
        + str(COUNT.get(k, 1))
        + ");"
    )


# These caller examples are never part of an experiment, a suggestion or a repair.
# They are also required on both sides of a calibration pair.
STABILITY = {
    "decimal": (
        r"return YAML.stringify(NaN)==='.nan\n'&&YAML.stringify(-0)==='-0\n';",
        r"const d=new YAML.Document(8.135);d.contents.minFractionDigits=1;return d.toString()==='8.135\n';",
    ),
    "literal": (
        r"""return same(YAML.parse('[false, "false", true, null]',{schema:'json'}),[false,'false',true,null]);""",
        "const d=YAML.parseDocument('mixed',{schema:'json'});return d.errors.length===1&&d.toJS()==='mixed';",
    ),
    "clock": (
        r"const dt=new Date('2022-12-12T23:04:07Z');return YAML.stringify(dt,{version:'1.1'})==='2022-12-12T23:04:07\n';",
        r"const dt=new Date('2022-12-12T00:00:00.001Z');return YAML.stringify(dt,{version:'1.1'})===dt.toISOString()+'\n';",
    ),
    "float": (
        "return YAML.parse('-.INF',{version:'1.1'})===-Infinity&&Number.isNaN(YAML.parse('.nan'));",
        "return YAML.parse('1.01')===1.01&&YAML.parse('Infinity')==='Infinity';",
    ),
    "style": (
        "return same(YAML.parse('[ n,N,y,Y ]',{version:'1.1'}),[false,false,true,true]);",
        "return same(YAML.parse('[ no, on ]'),['no','on']);",
    ),
    "pair": (
        r"const s='key: # inline\n  nested: hi\n';const t=String(YAML.parseDocument(s));return t.includes('# inline')&&same(YAML.parse(t),{key:{nested:'hi'}})&&String(YAML.parseDocument(t))===t;",
        r"const s='a: 1\n\n# second\nb: 2\n';return String(YAML.parseDocument(s))===s;",
    ),
    "document": (
        r"return YAML.stringify({x:true,z:null},['z'])==='z: null\n';",
        r"return YAML.stringify({x:{y:'z'}},4)==='x:\n    y: z\n';",
    ),
    "scalar": (
        r"""return YAML.parse(YAML.stringify({'key':'# comment'})).key==='# comment';""",
        r"const s=YAML.stringify({text:''});return YAML.parse(s).text==='';",
    ),
    "address": (
        "return same(bump(['--inspect=0','--inspect-mode','-t']),['--inspect=0','--inspect-mode','-t']);",
        "return same(bump(['--inspect-brk=dev:7123','--inspect=7']),['--inspect-brk=dev:7124','--inspect=127.0.0.1:8']);",
    ),
    "heading": (
        "const c=new Command().helpOption(false);return new Help().visibleOptions(c).length===0;",
        "const c=new Command().addOption(new Option('--hide').hideHelp());return !c.helpInformation().includes('--hide');",
    ),
    "label": (
        """const o=new Option('--kind <word>','type').choices(['one','two']);return new Help().optionDescription(o)==='type (choices: "one", "two")';""",
        "const o=new Option('--verbose','details').default(true);return new Help().optionDescription(o)==='details (default: true)';",
    ),
    "setter": (
        "const c=new Command().storeOptionsAsProperties();c.setOptionValueWithSource('tmpVal',0,'env');return c.tmpVal===0&&c.getOptionValueSource('tmpVal')==='env';",
        "const c=new Command().option('--color <s>').parse(['--color','red'],{from:'user'});return c.opts().color==='red'&&c.getOptionValueSource('color')==='cli';",
    ),
    "storage": (
        "const c=new Command().storeOptionsAsProperties(false);return c.setOptionValue('tmpVal',7)===c&&c.tmpVal===undefined&&c.opts().tmpVal===7;",
        "const c=new Command().option('--flag');try{c.storeOptionsAsProperties(false);return false;}catch(e){return e.message.includes('before adding options');}",
    ),
    "compare": (
        "const a={},b={};const x=diffArrays([a,b],[b]);return x[0].removed&&x[0].value[0]===a&&x[1].value[0]===b;",
        "const x=diffArrays([0,false,null],[0,false,null]);return x.length===1&&x[0].count===3;",
    ),
    "callback": (
        "const r=diffChars('a','A',{ignoreCase:true});return Array.isArray(r)&&r.length===1&&!r[0].added&&!r[0].removed;",
        "let count=0,early=false,v;const r=diffChars('cd','ceb',d=>{count++;early=!v;v=d;});v=true;for(let i=0;i<40;i++)await Promise.resolve();return !early&&count===1&&v.some(x=>x.added)&&r===undefined;",
    ),
    "eof": (
        r"return applyPatch('file','--- a\n+++ b\n@@ -1,1 +1,1 @@\n-file\n\\ No newline at end of file\n+done\n')==='done\n';",
        r"return applyPatch('file\n','--- a\n+++ b\n@@ -1,1 +1,1 @@\n-file\n+done\n\\ No newline at end of file\n')==='done';",
    ),
}


def hidden(k):
    return {
        "upstream": suite(k),
        **{"stable" + str(i + 1): prelude(k) + s for i, s in enumerate(STABILITY[k])},
    }
