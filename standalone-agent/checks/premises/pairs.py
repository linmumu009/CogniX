"""Paired controls authored for this study. They are not upstream bugs."""

from .tasks import PAIRS

# Actual task inputs and answers are never embedded in either candidate.
SOURCES = {
    "group": (
        """
    const groups=new Map()
    for(const label of x.registered)groups.set(label,[])
    x.visible.forEach((label,i)=>{
      if(!groups.has(label))groups.set(label,[])
      groups.get(label).push(i)
    })
    return [...groups]""",
        "of x.registered",
        "of x.visible",
    ),
    "origin": (
        """
    if(!x.paired)return true
    const off='preset' in x ? x.preset : false
    return (x.value===off)===x.negative""",
        "'preset' in x ? x.preset : false",
        "x.preset || false",
    ),
    "term": (
        """
    const alias=x.aliases.length ? '|'+x.aliases[0] : ''
    const parts=[x.name+alias]
    if(x.flags)parts.push('[options]')
    return parts.concat(x.args).join(' ')""",
        "if(x.flags)",
        "if(alias)",
    ),
    "xml": (
        r"""
    const tags={'+':'ins','-':'del'}
    return x.changes.map(({mark,value})=>{
      const tag=tags[mark]
      const escaped=value.replace(/&/g,'&amp;')
        .replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
      return tag?'<'+tag+'>'+escaped+'</'+tag+'>':escaped
    }).join('')""",
        "/&/g",
        "'&'",
    ),
    "radius": (
        """
    const positions=[]
    for(let d=1;d<=Math.max(x.left,x.right);++d){
      if(d<=x.right)positions.push(x.left+d)
      if(d<=x.left)positions.push(x.left-d)
    }
    return positions""",
        "d<=x.right",
        "d<=x.left",
    ),
    "headers": (
        """
    return {
      oldFileName:x.after.path,
      oldHeader:x.after.header,
      newFileName:x.before.path,
      newHeader:x.before.header,
      hunks:[]
    }""",
        "newHeader:x.before.header",
        "newHeader:x.before.path",
    ),
    "attach": (
        r"""
    const {text,note,indent}=x
    const add=comment=>/^\n+$/.test(comment)?comment.slice(1):
      comment.replace(/^(?! *$)/gm,indent)
    if(text.endsWith('\n'))return add(note)
    if(note.includes('\n'))return '\n'+add(note)
    return (text.endsWith(' ')?'':' ')+note""",
        r"if(note.includes('\n'))",
        r"if(text.includes('\n'))",
    ),
    "anchor": (
        """
    let n=1
    while(x.used.includes(x.prefix+n))n++
    return x.prefix+n""",
        "while(x.used.includes(x.prefix+n))n++",
        "n+=new Set(x.used).size",
    ),
    "reviver": (
        """
    const out=x.values.slice()
    for(let i=0;i<out.length;i++)if(out[i]===x.skip)delete out[i]
    return {length:x.values.length,entries:Object.entries(out)}""",
        "x.values.slice()\n    for(let i=0;i<out.length;i++)if(out[i]===x.skip)delete out[i]",
        "x.values.filter(v=>v!==x.skip)",
    ),
    "cursor": (
        """
    const limit=JSON.stringify(x.values).length
    const contains=(a,b)=>x.at>=a&&(x.at<b||(x.inclusive&&x.at===b))
    if(!contains(0,limit))return null
    for(let i=0;i<x.values.length;i++){
      const start=2*i+1
      if(contains(start,start+1))return ['number',start]
    }
    return ['array',0]""",
        "if(contains(start,start+1))",
        "if(x.at===start)",
    ),
    "insert": (
        """
    const list=x.items.slice()
    if(x.at<0||x.at>=list.length)list.push(x.put)
    else list.splice(x.at,x.insert?0:1,x.put)
    return list""",
        "x.insert?0:1",
        "1",
    ),
    "lookup": (
        """
    const section=x.doc[x.section]
    return section && x.key in section ? section[x.key] : x.fallback""",
        "section && x.key in section ? section[x.key] : x.fallback",
        "section && section[x.key] || x.fallback",
    ),
}


def controlled(k, bad):
    if k not in PAIRS:
        raise ValueError("unpaired port")
    body, clean, fault = SOURCES[k]
    if body.count(clean) != 1:
        raise ValueError(k)
    return (
        "module.exports = function run(x) {"
        + (body.replace(clean, fault) if bad else body)
        + "\n};\n"
    )
