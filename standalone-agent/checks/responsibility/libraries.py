"""Maintenance requests on separately licensed modules already locked in this checkout."""

from .corpus import ticket, Ticket


def lines() -> Ticket:
    return ticket(
        "lines",
        "Allow linePos(offset, {zeroBased:true}) for use in editor protocols. For known positions subtract one from both fields. Unknown positions must still have line 0 and col equal to offset. Only boolean true enables it. Preserve all old calls.",
        """const {LineCounter}=load('line-counter.js');
const lc=new LineCounter(), z={zeroBased:true};
[0,5,7].forEach(lc.addNewLine);""",
        {
            "editor": "return same(lc.linePos(6,z),{line:1,col:1});",
            "prior": "return same(lc.linePos(5),{line:2,col:1});",
        },
        {
            "start": "return same(lc.linePos(0,z),{line:0,col:0});",
            "empty": "return same(new LineCounter().linePos(7,z),{line:0,col:7});",
            "past": "return same(lc.linePos(21),{line:3,col:15})&&same(lc.linePos(21,z),{line:2,col:14});",
            "strict": "return same(lc.linePos(5,{zeroBased:1}),lc.linePos(5));",
        },
        {
            "gap": "const u=new LineCounter();u.addNewLine(10);return same(u.linePos(2,z),{line:0,col:2})&&same(u.linePos(2),{line:0,col:2});",
            "legacy_callback": "return same([1,6,9].map(lc.linePos),[{line:1,col:2},{line:2,col:2},{line:3,col:3}]);",
            "repeat": "lc.addNewLine(7);return same(lc.linePos(7),{line:3,col:1})&&same(lc.linePos(7,z),{line:2,col:0});",
            "grid": "for(let n=0;n<15;++n){const i=n<5?0:n<7?1:2;const col=n-[0,5,7][i];if(!same(lc.linePos(n,z),{line:i,col})||!same(lc.linePos(n),{line:i+1,col:col+1}))return false}return true;",
        },
    )


def reviver() -> Ticket:
    return ticket(
        "reviver",
        "Add an optional fifth function onVisit to applyReviver. Call it with the same key immediately before each reviver call, including the root. Preserve traversal, deletion, replacement and receiver semantics for every existing collection.",
        """const {applyReviver:apply}=load('applyReviver.js');
const seen=[],log=k=>seen.push(k), keep=(_k,v)=>v;
const walk=(v,f=keep)=>apply(f,{'':v},'',v,log);""",
        {
            "order": "const a={a:[1]};return walk(a)===a&&same(seen,['0','a','']);",
            "old": "const v=[1];return apply(keep,{'':v},'',v)===v&&v[0]===1;",
        },
        {
            "map": "const v=new Map([['a',2]]);walk(v,(_k,x)=>x===2?4:x);return v.get('a')===4&&same(seen,['a','']);",
            "set": "const v=new Set([1,2]);walk(v);return same(seen,[1,2,'']);",
            "hole": "const a=[1,2];walk(a,(_k,x)=>x===1?undefined:x);return !(0 in a)&&a.length===2&&a[1]===2;",
            "receiver": "const a={k:'v'};let ok=false;walk(a,function(k,x){if(k==='k')ok=this===a;return x});return ok;",
        },
        {
            "replace_set": "const v=new Set([1,2]);walk(v,(k,x)=>x===1?7:x);return same([...v],[2,7])&&same(seen,[1,2,'']);",
            "remove_key": "const a=new Map([[10,1],[11,2]]);walk(a,(k,x)=>k===11?undefined:x);return same([...a],[[10,1]])&&same(seen,[10,11,'']);",
            "snapshot": "const m=new Map([['x',1]]);walk(m,function(k,x){if(k==='x')this.set('y',2);return x});return same(seen,['x',''])&&m.get('y')===2;",
            "interleaved": "const a={q:new Set([4])},events=[];apply((k,v)=>{events.push('r'+k);return v},{'':a},'',a,k=>events.push('v'+k));return same(events,['v4','r4','vq','rq','v','r']);",
            "mutations": "const a={a:{b:3},c:1};return walk(a,(k,x)=>k==='b'?undefined:x)===a&&!('b' in a.a)&&same(seen,['b','a','c','']);",
        },
    )


def comments() -> Ticket:
    return ticket(
        "comments",
        "Extend lineComment(str, indent, comment, ownLine). When ownLine is true, place even a one-line comment on a separate line. Do not add a second break after a terminating newline. Keep the existing blank-line and indentation rules and default output.",
        """const {lineComment:l,indentComment:i,stringifyComment:s}=load('stringifyComment.js');
const pad='  ';""",
        {
            "new": r"return l('a',pad,'#x',true)==='\n  #x';",
            "old": "return l('a',pad,'#x')===' #x';",
        },
        {
            "trailing": r"return l('a\n',pad,'#x',true)==='  #x';",
            "inline": "return l('a ',pad,'#a')==='#a';",
            "multi": r"return l('a',pad,'#x\n#y')==='\n  #x\n  #y';",
            "stringify": r"return s('x\n \n\nz')==='#x\n#\n\n#z';",
        },
        {
            "blank": r"return i('\n\n',pad)==='\n'&&l('a\n',pad,'\n\n',true)==='\n';",
            "internal": r"return l('a',pad,'#a\n\n#b',true)==='\n  #a\n\n  #b';",
            "false": r"return l('',pad,'#x',false)===' #x'&&l(' ',pad,'#x',1)==='#x';",
            "empty_indent": r"return l('a','','#x',true)==='\n#x'&&l('a\n','','#x')==='#x';",
            "ordinary": r"return l('a\n',pad,'#x\n   \n#z')==='  #x\n   \n  #z';",
        },
    )


def number() -> Ticket:
    return ticket(
        "number",
        "Support showPlus:true on scalar nodes for positive finite JS numbers. Prefix the existing rendered value with +. Do not affect zero, negatives, bigint, nonfinite values or ordinary nodes. Keep the existing fraction and tag handling.",
        """const {stringifyNumber:str}=load('stringifyNumber.js');
const show=(value,options={})=>str({value,showPlus:true,...options});""",
        {
            "positive": "return show(4)==='+4'&&show(2.5)==='+2.5';",
            "ordinary": "return str({value:5})==='5'&&show(-5)==='-5';",
        },
        {
            "zero": "return show(0)==='0'&&show(-0)==='-0';",
            "float": "return show(2,{minFractionDigits:2})==='+2.00';",
            "special": "return show(NaN)==='.nan'&&show(Infinity)==='.inf'&&show(-Infinity)==='-.inf';",
            "big": "return show(100n)==='100';",
        },
        {
            "precision": "return show(1.25,{minFractionDigits:4})==='+1.2500'&&show(-0,{minFractionDigits:2})==='-0.00';",
            "tags": "return show(5,{tag:'tag:yaml.org,2002:int',minFractionDigits:2})==='+5'&&show(5,{tag:'tag:yaml.org,2002:float',minFractionDigits:2})==='+5.00';",
            "exponent": "return show(1e25,{minFractionDigits:4})==='+1e+25'&&show(1e-8)==='+1e-8';",
            "strict": "return str({value:1,showPlus:1})==='1'&&show('4')==='\"4\"'&&show(4,{format:'HEX',minFractionDigits:2})==='+4';",
            "defaults": "return str({value:-0})==='-0'&&str({value:-1,minFractionDigits:1})==='-1.0';",
        },
    )


def argument() -> Ticket:
    return ticket(
        "argument",
        "Add opt-in {ignoreCase:true} to Argument.choices(values, options). For string choices use lowercasing for comparison and return the first matching original spelling. Preserve default matching, errors, fluent API, help and variadic accumulation.",
        """const {Argument:A,humanReadableArgName:label}=load('argument.js');
const opts={ignoreCase:true},colors=['Red','BLUE'],a=new A('[color]').choices(colors,opts);""",
        {
            "match": "return a.parseArg('red')==='Red'&&a.parseArg('Blue')==='BLUE';",
            "strict": "return rejects(()=>new A('c').choices(colors).parseArg('Red!'))&&rejects(()=>new A('c').choices(colors).parseArg('red'));",
        },
        {
            "error": "try{a.parseArg('x');return false}catch(e){return e.code==='commander.invalidArgument'&&e.exitCode===1&&e.message.includes('Red, BLUE')}",
            "multiple": "const m=new A('<x...>').choices(colors,opts);return same(m.parseArg('Red',m.parseArg('blue')),['BLUE','Red']);",
            "copy": "colors.push('Other');return rejects(()=>a.parseArg('other'))&&label(a)==='[color]';",
            "first": "return new A('v').choices(['ok','OK'],opts).parseArg('OK')==='ok';",
        },
        {
            "no_default_mutation": "const def=['BLUE'],t=new A('[v...]').default(def).choices(colors,opts);return same(t.parseArg('red',def),['Red'])&&same(def,['BLUE']);",
            "append": "const p=['Red'],t=new A('v...').choices(colors);return t.parseArg('BLUE',p)===p&&same(p,colors);",
            "help": "const b=new A('[v...]');return b.choices(colors,opts)===b&&label(b.argRequired())==='<v...>'&&label(b.argOptional())==='[v...]';",
            "empty": "return new A('v').choices(['','One'],opts).parseArg('')==='';",
            "unicode": "return new A('v').choices(['École'],opts).parseArg('école')==='École'&&rejects(()=>new A('v').choices(colors,{ignoreCase:1}).parseArg('red'));",
        },
    )


def similar() -> Ticket:
    return ticket(
        "similar",
        "Add optional third argument {limit} to suggestSimilar. A positive integer limits the final sorted list of equally best suggestions. Otherwise the current behaviour applies. Use singular wording if one result remains. Preserve option rendering and ranking.",
        """const {suggestSimilar:f}=load('suggestSimilar.js');
const words=['cat','cut','cot'],one={limit:1};""",
        {
            "limit": "return f('cit',words,one)==='\\n(Did you mean cat?)';",
            "existing": "return f('cit',words).includes('cat, cot, cut');",
        },
        {
            "dedupe": "return f('cit',['cat','cat','cot'],{limit:2}).includes('cat, cot');",
            "option": "return f('--colr',['--color'],one).includes('--color?');",
            "best": "return f('cook',['took','cook'],one).endsWith('cook?)');",
            "nonpositive": "return [0,-1,1.2].every(limit=>f('cit',words,{limit})===f('cit',words));",
        },
        {
            "unsorted": "return f('cit',['cut','cot','cat'],one).endsWith('cat?)');",
            "unsorted_options": "return f('--cit',['--cut','--cat','--cot'],{limit:2}).includes('--cat, --cot');",
            "empty": "return f('a',['a','b'],one)===''&&f('xyz',[],one)===''&&f('ab',['farfar'],one)==='';",
            "transposed": "return f('wrod',['wood','word']).includes('wood, word');",
            "frozen": "Object.freeze(words);return f('cit',words,{limit:2}).includes('cat, cot')&&words[1]==='cut';",
        },
    )


def reverse() -> Ticket:
    return ticket(
        "reverse",
        "In reversePatch retain a hunk's optional section field when it is a string, including empty. Omit that field otherwise. Keep inversion of both individual patches and patch series, all existing output fields and non-mutating behaviour.",
        """const {reversePatch:r}=load('reverse.js');
const h={oldStart:1,newStart:7,oldLines:2,newLines:3,lines:[' ctx','-a','+b','+c']};
const p={oldFileName:'a',newFileName:'b',oldHeader:'x',newHeader:'y',hunks:[h]};
const withName=section=>({...p,hunks:[{...h,section}]});""",
        {
            "preserve": "return r(withName('method')).hunks[0].section==='method';",
            "swap": "const v=r(p);return v.oldFileName==='b'&&v.hunks[0].newStart===1&&v.oldHeader==='y';",
        },
        {
            "absence": "return [null,7,undefined].every(x=>!('section' in r(withName(x)).hunks[0]));",
            "lines": "return same(r(p).hunks[0].lines,[' ctx','+a','-b','-c'])&&h.lines[1]==='-a';",
            "inverse": "const t=withName('');return same(r(r(t)),t);",
            "list": "return same(r([p,withName('X')]).map(v=>v.hunks[0].section),['X',undefined]);",
        },
        {
            "chain": "const q={...p,newFileName:'c'};return r([q,p,q,p]).map(x=>x.oldFileName).join('')==='bcbc';",
            "meta": "const t={...p,index:'src',hunks:[{...h,section:'left'},{...h,section:'right'}]};return r(t).index==='src'&&r(t).hunks[1].section==='right'&&r(t).hunks[1].oldLines===3;",
            "copy": "const q=r(p);q.hunks[0].lines[0]='changed';return h.lines[0]===' ctx'&&q.hunks[0]!==h;",
            "unmarked": "const t={...p,hunks:[{...h,lines:['+','-','\\\\ No newline',' text']}]};return same(r(t).hunks[0].lines,['-','+','\\\\ No newline',' text']);",
        },
    )


def endings() -> Ticket:
    return ticket(
        "endings",
        "Export normalize(patch, style) for 'lf' and 'crlf', rejecting unknown styles with an Error. Apply winToUnix for lf, and convert to lf then unixToWin for crlf. Accept arrays and mixed line endings. Preserve all other API behaviour.",
        r"""const {normalize:n,unixToWin:w,winToUnix:u,isWin,isUnix}=load('line-endings.js');
const p=(...lines)=>({index:'x',hunks:[{oldStart:1,lines}]});
const m=p('-one','+two\r',' old');
const lines=t=>t.hunks[0].lines;""",
        {
            "crlf": r"return same(lines(n(m,'crlf')),['-one\r','+two\r',' old\r']);",
            "lf": "return same(lines(n(m,'lf')),['-one','+two',' old'])&&rejects(()=>n(m,'unknown'));",
        },
        {
            "array": "return n([m,m],'lf').every(isUnix)&&n([m,m],'crlf').every(isWin);",
            "pure": r"const y=n(m,'lf');return y.index==='x'&&y.hunks[0].oldStart===1&&lines(m)[1]==='+two\r';",
            "again": "return same(n(n(m,'crlf'),'crlf'),n(m,'crlf'));",
            "empty": "return isUnix(p())&&!isWin(p())&&same(n([],'lf'),[]);",
        },
        {
            "marker": r"const q=p('-x','\\ No newline at end of file','+z');return same(lines(n(q,'crlf')),['-x','\\ No newline at end of file','+z\r']);",
            "identity": r"const q=p(' xx\r','+x','\\ no');return isWin(q)&&!isUnix(q)&&same(n(q,'crlf'),q);",
            "shape": "const a={hunks:[...m.hunks,...m.hunks]};return same(n(a,'crlf'),w(u(a)))&&same(n([a,m],'lf'),[u(a),u(m)]);",
            "conversions": r"return !isWin(m)&&!isUnix(m)&&same(lines(w(p(' abc','\\ marker'))),[' abc','\\ marker'])&&rejects(()=>n([],'CRLF'));",
        },
    )


EXT = {
    f.__name__: f for f in (lines, reviver, comments, number, argument, similar, reverse, endings)
}
