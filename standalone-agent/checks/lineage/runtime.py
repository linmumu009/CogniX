"""Only the review module is writable. Official assertions use read-only callers in guest VMs."""

from __future__ import annotations

from functools import lru_cache
from checks.engineering.ledger import check
from checks.green_review.packages import package
from engineering.runner import run_tests
from responsibility.lab import Lab, worker
from .source import CASES, FILE_NAME, HERE, archive

PRIOR = "original_suite"
LATER = "later_suite"
COUNTS = {
    "array": (1, 1),
    "json": (1, 2),
    "parse": (2, 1),
    "word": (1, 1),
    "output": (1, 1),
    "negative": (17, 4),
    "source": (4, 1),
    "fold": (2, 1),
}


def suite(k, after):
    item = archive()[k]["tests"]["corrected" if after else "submitted"]
    snippet = item["snippet"]
    header = "const {test,it,expect,assert,confirmed}=load('check.js');\n"
    if k == "negative":
        if after:
            snippet = "const negativeNumbers=[\n" + snippet + "\n];"
        # Run each upstream table row as a positional argument, with errors captured in the guest.
        snippet += r"""
for(const [value,consume] of negativeNumbers){
 test('positional',()=>{
   const cmd=new commander.Command().exitOverride().configureOutput({writeErr(){}});
   cmd.argument('<value>');
   let ok=true;
   try{cmd.parse([value],{from:'user'});}catch{ok=false;}
   assert.equal(ok,consume);
   if(consume)assert.deepEqual(cmd.args,[value]);
 });
}"""
    if CASES[k][0] == "commander":
        header += "const commander=load('command.js');\n"
    elif k == "fold":
        if after:
            header += "const YAML=load('index.js');\n"
        else:
            header += r"""const {foldFlowLines:fold,FOLD_FLOW}=load('fold.js');
const src='abc def ghi jkl mno pqr stu vwx yz\n';
let onFold,options;
function before(){onFold=()=>onFold.n++;onFold.n=0;
 options={indentAtStart:0,lineWidth:10,minContentWidth:0,onFold};}
"""
            snippet = snippet.replace("() => {", "() => {before();")
    else:
        names = {
            "json": "diffJson,canonicalize",
            "array": "diffArrays",
            "word": "wordDiff",
            "parse": "parsePatch",
        }
        header += "const {" + names[k] + "}=load('" + FILE_NAME[k] + "');\n"
        snippet = snippet.replace("console.log(diffResult);", "")
    return header + snippet + "\nreturn confirmed(" + str(COUNTS[k][after]) + ");"


@lru_cache(None)
def tools(k):
    extras = dict(archive()[k]["support"])
    extras["check.js"] = (HERE / "check.js").read_text("utf8")
    if CASES[k][0] == "commander":
        extras.update(package("commander"))
        src = extras["command.js"]
        if k == "negative":
            i = src.index("const negativeNumberArg =")
            j = src.index("\n    };", i) + 7
            src = (
                src[:i]
                + "const negativeNumberArg = (arg) => this.negativeNumberArg(arg);"
                + src[j:]
            )
        # Remove the relevant native implementations before installing the candidate.
        # Otherwise a missing candidate method could silently call an already-correct release.
        methods = {
            "negative": ["negativeNumberArg"],
            "source": ["getOptionValueSourceWithGlobals"],
            "output": ["copyInheritedSettings", "configureOutput"],
        }[k]
        src += "\nconst target=require('" + FILE_NAME[k] + "').Command.prototype;\n"
        src += "for(const name of " + str(methods) + "){Command.prototype[name]=target[name];}\n"
        extras["command.js"] = src
    elif k == "fold":
        extras.update(package("yaml"))
        extras["stringify/foldFlowLines.js"] = "module.exports=require('fold.js');"
    check(FILE_NAME[k] not in extras, "collision with release support")
    return extras


def identify(files):
    (name,) = files
    k = name.removesuffix(".js")
    check(name == FILE_NAME[k], "wrong file name")
    return k


def bundle(files, tests):
    k = identify(files)
    extra = tools(k) if LATER in tests or PRIOR in tests else archive()[k]["support"]
    return {**extra, **files}


def checks(files, tests, executor=run_tests):
    return executor(bundle(files, tests), tests)


def observe(change, jobs, executor=worker):
    k = identify(change.base)
    aux = archive()[k]["support"]
    if not aux:
        return executor(change, jobs)
    from dataclasses import replace

    return executor(
        replace(change, base={**aux, **change.base}, current={**aux, **change.current}), jobs
    )


def lab(engine=None):
    if engine:
        return Lab(
            tests=lambda f, t: checks(f, t, engine.cases),
            observe=lambda c, j: observe(c, j, engine.observe),
        )
    return Lab(tests=checks, observe=observe)
