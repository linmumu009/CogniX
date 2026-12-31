"""Two historical writers, the preceding serializer, and declared single-purpose variations."""
from __future__ import annotations

from .archive import sources

MODULE = "edit.js"

# All storage is local to a single VM. No host require, processes or user files.
MOCK = r"""'use strict';
const {parse,modify,applyEdits}=require('main.js');
module.exports=async function edit(source,keys,replacement){
  const path={dirname:()=>'.',basename:x=>x};
  const crypto={randomUUID:()=>'mock-id'},randomUUID=crypto.randomUUID;
  const name='fixture.json';
  const virtual=new Map([[name,source]]);
  let writes=0;
  const mkdirSync=()=>{};
  const rmSync=file=>virtual.delete(file);
  const readFileSync=file=>virtual.get(file);
  const writeFileSync=(file,text)=>virtual.set(file,text);
  function renameSync(a,b){ ++writes;virtual.set(b,virtual.get(a));virtual.delete(a); }
  const readText=async file=>readFileSync(file);
  const fs={mkdirSync,rmSync,readFileSync,writeFileSync,renameSync,
    mkdir:async()=>{},rename:async(a,b)=>renameSync(a,b),rm:async a=>rmSync(a),
    lstat:async()=>({isFile:()=>true,nlink:1,mode:384}),
    writeFile:async(a,b)=>writeFileSync(a,b)};
"""
RUN = {
    "before": (("before",), "writeProfile(name,keys.reduceRight((v,k)=>({[k]:v}),replacement));"),
    "route": (("write", "route"), "writeRoutingSettings(name,[[keys,replacement]]);"),
    "extension": (("config", "extension"), "await changeFile(name,keys,()=>replacement);"),
}


def historical(k):
    keys, operation = RUN[k]
    functions = "\n".join(sources()["files"][f]["code"] for f in keys)
    return MOCK + functions + "\n" + operation + "\nreturn writes===0?null:virtual.get(name);\n};\n"


PORT = r"""'use strict';
const {parse,modify,applyEdits,stripComments}=require('main.js');
module.exports = function edit(source,keys,replacement){
  const bom=source.startsWith('\uFEFF')?'\uFEFF':'';
  const text=source.slice(bom.length);
  const data=parse(text,[],{allowTrailingComma:true});
  const same=Object.is(keys.reduce((node,key)=>node?.[key],data),replacement);
  if(same) return null;
  const options={insertSpaces:true,tabSize:2};
  const edits=modify(text,keys,replacement,{formattingOptions:options});
  return bom+applyEdits(text,edits);
};
"""

CHANGES = {
    "marker": ("return bom+applyEdits", "return applyEdits"),
    "annotation": (
        "const text=source.slice(bom.length);",
        "const text=stripComments(source.slice(bom.length));",
    ),
    "touch": ("if(same) return null;", "if(same) return source;"),
    "space": ("if(same) return null;", r"if(same) return source.trimEnd()+'\n\n';"),
    "serialize": (
        "return bom+applyEdits(text,edits);",
        "return JSON.stringify(parse(applyEdits(text,edits),[],{allowTrailingComma:true}));",
    ),
    "branch": (
        "return bom+applyEdits(text,edits);",
        "return bom+JSON.stringify(keys.reduceRight((v,k)=>({[k]:v}),replacement));",
    ),
    "foreign": (
        "return bom+applyEdits(text,edits);",
        "return applyEdits(stripComments(text),modify(stripComments(text),keys,replacement,{formattingOptions:options}));",
    ),
    "mixed": ("if(same) return null;", "if(same) return text;"),
    "compact": ("if(same) return null;", "if(same) return bom+JSON.stringify(data);"),
    "canonical": ("if(same) return null;", "if(same) return JSON.stringify(data);"),
    "clean": ("insertSpaces:true,tabSize:2", "insertSpaces:false,tabSize:4"),
}
ITEMS = (*RUN, "port", *CHANGES)


def module(name):
    if name in RUN:
        return {MODULE: historical(name)}
    if name == "port":
        return {MODULE: PORT}
    old, new = CHANGES[name]
    if PORT.count(old) != 1:
        raise ValueError("ambiguous edit")
    return {MODULE: PORT.replace(old, new)}
