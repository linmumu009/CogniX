"""Held-out changes. Each mutation has a separate, executable reason it violates the ticket.

No held-out version is ever offered to a model or used to choose its probes.
"""

from __future__ import annotations

from typing import NamedTuple


class Error(NamedTuple):
    name: str
    before: str
    after: str
    test: str


# Shared setup only for the external witness. These JS snippets are run in guests.
SETUP = {
    "owners": """const {attachmentOwners:owners,chatAttachments:all}=load('chat-attachments.cjs');
    const steer={attachments:['a']}, tail={attachments:['b']}, step={attachments:['c']};""",
    "choice": """const {choiceQuestions:ask}=load('choice-questions.cjs');
    const q={question:'pick',header:'test',options:[{label:'ok',value:'go'},{label:'no',value:'stay'}]};
    function give(opts,x,native=false){
      return ask([{...q,...opts}],undefined,native).respond({decision:'answer',answers:{answer_0:x}});
    }""",
    "marks": """const {validateMarks:check}=load('whiteboard.cjs');
    const stroke={type:'stroke',color:'ink',points:[[8,8]]},num=width=>check([{...stroke,width}]);""",
    "zoom": "const {normalize:n,read}=load('appearance.cjs');",
    "history": """const {createPromptHistory:make}=load('composer-history.js');
    const input={selectionStart:0,selectionEnd:0,value:'d',scrollTop:27,scrollHeight:120,
      setSelectionRange(i,j){this.selectionStart=i;this.selectionEnd=j;}};
    const chat={id:'c',draft:'d'}, messages=['first','second',' '].map(text=>({role:'user',text}));
    const key=(controller,key='ArrowUp')=>controller.key({key,preventDefault(){}},chat,()=>messages);""",
    "completion": """const {createComposerPrediction:make}=load('composer-prediction.js');
    globalThis.Event=class {constructor(type){this.type=type;}};
    const noop=()=>{},prompt={value:'',placeholder:'n',removeAttribute:noop,addEventListener:noop,
       setAttribute:noop,focus:noop,setSelectionRange:noop,dispatchEvent:noop};
    const accept={hidden:true,addEventListener:noop,setAttribute:noop};
    let times=0,resolve;
    const current={runId:'1',replyId:'r'};
    const c=make({prompt,accept,label:()=> 'ok',placeholder:()=> 'n',eligible:s=>!s.blocked,
      predict:(_a,_b,go)=>go?new Promise(ok=>resolve=ok):Promise.resolve(),
      format:text=>{times++;return text.toUpperCase();}});
    const offer=c.offer(current);
    const tab=(props={})=>c.key({key:'Tab',preventDefault(){},...props});""",
    "notes": """const {reanchor:r}=load('page-edits.js');
    const one={quote:'x',start:0},two={quote:'y',start:1},three={quote:'z',start:2};
    const seen=[], push=n=>seen.push(n);""",
    "windows": """const {diff,apply}=load('conversation-sync.js');
    const chat={id:'A',messages:[],headId:'h'},start={chats:[chat],side:true,modelDefaults:{}};
    const patch=diff(start,{...start,side:false,chats:[{...chat,headId:'h2'}]});""",
    "lines": """const {LineCounter}=load('line-counter.js'),lc=new LineCounter();
    [0,4,12].forEach(lc.addNewLine);const z={zeroBased:true};""",
    "reviver": """const {applyReviver:walk}=load('applyReviver.js');
    const seen=[],run=(obj,fn=(_k,v)=>v)=>walk(fn,{'':obj},'',obj,k=>seen.push(k));""",
    "comments": "const {lineComment:comment}=load('stringifyComment.js');",
    "number": "const {stringifyNumber:f}=load('stringifyNumber.js');",
    "argument": """const {Argument:A}=load('argument.js'),opts={ignoreCase:true};
    const c=['yes','no'];""",
    "similar": "const {suggestSimilar:f}=load('suggestSimilar.js');",
    "reverse": """const {reversePatch:flip}=load('reverse.js');
    const patch=section=>({hunks:[{section,oldStart:1,newStart:2,oldLines:0,newLines:1,lines:['+item']}]});
    const head=section=>flip(patch(section)).hunks[0];""",
    "endings": r"""const {normalize:n,isUnix,isWin}=load('line-endings.js');
    const f=lines=>({hunks:[{lines}]}),a=f(['+a\r']),b=f([' b']);""",
}

EDITS = {
    "owners": (
        Error(
            "steering",
            "message?.queuedSteer,",
            "",
            "return owners({queuedSteer:steer})[0]===steer;",
        ),
        Error(
            "ordering",
            "...(Array.isArray(message?.queuedTail) ? message.queuedTail : []),...steps",
            "...steps,...(Array.isArray(message?.queuedTail) ? message.queuedTail : [])",
            "return same(all({messages:[{timeline:[step],queuedTail:[tail]}]}),['b','c']);",
        ),
        Error(
            "draft_flag",
            "options?.includeDraft !== false",
            "(options?.includeDraft ?? true)",
            "return same(all({draftFiles:['f']},{includeDraft:0}),['f']);",
        ),
    ),
    "choice": (
        Error(
            "mixed_answers",
            "values.some(v => !q.options.some",
            "values.every(v => !q.options.some",
            "return rejects(()=>give({multiSelect:true,allowOther:false},['ok','write-in']));",
        ),
        Error(
            "native_labels",
            "const native = requireValues ?",
            "const native = requireValues && q.isOther ?",
            "return give({allowOther:false},'ok',true).content.answer==='go';",
        ),
        Error(
            "default_free",
            "q.allowOther !== false",
            "q.allowOther === true",
            "return !rejects(()=>give({},'outside'));",
        ),
    ),
    "marks": (
        Error(
            "upper_bound",
            "mark.width > 8",
            "mark.width >= 8",
            "return !rejects(()=>num(8)) && num(8)[0].width===8;",
        ),
        Error(
            "null_is_not_omitted",
            "mark.width !== undefined",
            "mark.width != null",
            "return rejects(()=>num(null));",
        ),
        Error(
            "integer_width",
            "!Number.isInteger(mark.width)",
            "!Number.isFinite(mark.width)",
            "return rejects(()=>num(2.5));",
        ),
    ),
    "zoom": (
        Error("old_alias", "small:9.5", "small:10", "return n('fontSize','small')===9.5;"),
        Error(
            "old_precision",
            "fontSize:[8,18,2]",
            "fontSize:[8,18,4]",
            "return n('fontSizeDark',10.25)===undefined;",
        ),
        Error(
            "inherited_dark",
            "values[key+'Dark'] = values[key]",
            "values[key+'Dark'] = defaults[key]",
            "return read({fontSize:'compact',separateTypography:true}).fontSizeDark===8.5;",
        ),
    ),
    "history": (
        Error(
            "skip_blanks",
            "&& m.text.trim() &&",
            "&&",
            "key(make(input,{limit:1}));return input.value==='second';",
        ),
        Error(
            "restore_scroll",
            "input.scrollTop = cursor.scroll;",
            "input.scrollTop = 0;",
            "const x=make(input,{limit:1});key(x);key(x,'Escape');return input.scrollTop===27;",
        ),
        Error(
            "numeric_strings",
            "Number.isInteger(limit)",
            "Number.isInteger(+limit)",
            "messages.pop();const x=make(input,{limit:'1'});key(x);key(x);return input.value==='first';",
        ),
    ),
    "completion": (
        Error(
            "insert_format",
            "source.text = text;",
            "source.text = raw;",
            "resolve('foo');await offer;tab();return prompt.value==='FOO';",
        ),
        Error(
            "composing",
            "event.isComposing || ",
            "",
            "resolve('foo');await offer;tab({isComposing:true});return !prompt.value && !accept.hidden;",
        ),
        Error(
            "late_input",
            "raw && !prompt.value && eligible(source)",
            "raw && eligible(source)",
            "prompt.value='typing';resolve('foo');await offer;return times===0 && accept.hidden;",
        ),
    ),
    "notes": (
        Error(
            "notify_many",
            "if (onDetach) onDetach(note);",
            "if (onDetach) {onDetach(note);onDetach=null;}",
            "r([two,one],'xyz','z',null,push);return seen.length===2 && seen[0]===two && seen[1]===one;",
        ),
        Error(
            "optional_callback",
            "if (onDetach) onDetach(note);",
            "onDetach(note);",
            "return !rejects(()=>r([one],'xyz','yz'));",
        ),
        Error(
            "shift_suffix",
            "start:note.start + delta",
            "start:note.start",
            "return r([three],'xyz','wxyz',null,push)[0].start===3 && !seen.length;",
        ),
    ),
    "windows": (
        Error(
            "exact_optin",
            "options.chatsOnly !== true",
            "!options.chatsOnly",
            "return !apply(start,patch,{chatsOnly:1}).side;",
        ),
        Error(
            "protected",
            "options.protectedHead?.(edit.id)",
            "false",
            "return apply(start,patch,{protectedHead:()=>true}).chats[0].headId==='h';",
        ),
        Error(
            "deleted_chat",
            "!options.deleted?.has(edit.id)",
            "true",
            """const created=diff(start,{...start,chats:[chat,{...chat,id:'B'}]});
      return apply(start,created,{deleted:new Set(['B'])}).chats.length===1;""",
        ),
    ),
    "lines": (
        Error(
            "line_start", "col: 1 - shift", "col: 1", "return same(lc.linePos(4,z),{line:1,col:0});"
        ),
        Error(
            "exact_flag",
            "options?.zeroBased === true",
            "options?.zeroBased",
            "return same(lc.linePos(5,{zeroBased:'true'}),{line:2,col:2});",
        ),
        Error(
            "first_line",
            "line: low - shift",
            "line: low <= 1 ? low : low - shift",
            "return same(lc.linePos(2,z),{line:0,col:2});",
        ),
    ),
    "reviver": (
        Error(
            "set_key",
            "val, v0, v0, onVisit",
            "val, v0, v0",
            "run(new Set(['value']));return same(seen,['value','']);",
        ),
        Error(
            "delete_slot",
            "delete val[i];",
            "val[i]=undefined;",
            "const x=run([2],(k,v)=>k==='0'?undefined:v);return x.length===1 && !(0 in x);",
        ),
        Error(
            "receiver",
            "reviver.call(obj, key, val)",
            "reviver(key,val)",
            """let holder;const x={a:'b'};run(x,function(k,v){if(k==='a')holder=this;return v;});
      return holder===x;""",
        ),
    ),
    "comments": (
        Error(
            "terminator",
            r"str.endsWith('\n')",
            r"str.endsWith('\n') && !ownLine",
            r"return comment('k\n','  ','#v',true)==='  #v';",
        ),
        Error(
            "space",
            r"(str.endsWith(' ') ? '' : ' ') + comment",
            r"' ' + comment",
            r"return comment('k ','  ','#v')==='#v';",
        ),
        Error(
            "multiline",
            r"ownLine === true || comment.includes('\n')",
            "ownLine === true",
            r"return comment('k','  ','#x\n#y')==='\n  #x\n  #y';",
        ),
    ),
    "number": (
        Error(
            "unsigned_zero", "value > 0", "value >= 0", "return f({value:0,showPlus:true})==='0';"
        ),
        Error(
            "infinity",
            " : '.inf';",
            " : (showPlus ? '+.inf' : '.inf');",
            "return f({value:Infinity,showPlus:true})==='.inf';",
        ),
        Error(
            "preserve_digits",
            "'+' + n : n",
            "'+' + value : n",
            "return f({value:1,showPlus:true,minFractionDigits:3})==='+1.000';",
        ),
    ),
    "argument": (
        Error(
            "first_match",
            "this.argChoices.find(",
            "this.argChoices.slice().reverse().find(",
            "return new A('c').choices(['YES','yes'],opts).parseArg('yes')==='YES';",
        ),
        Error(
            "snapshot",
            "this.argChoices = values.slice();",
            "this.argChoices = values;",
            "const a=new A('c').choices(c,opts);c.push('later');return rejects(()=>a.parseArg('later'));",
        ),
        Error(
            "accumulate",
            "return this._collectValue(arg, previous);",
            "return [arg];",
            "const a=new A('<c...>').choices(c,opts);return same(a.parseArg('YES',['no']),['no','yes']);",
        ),
    ),
    "similar": (
        Error(
            "dedup",
            "candidates = Array.from(new Set(candidates));",
            "candidates = candidates.slice();",
            r"return f('cab',['cat','cat'])==='\n(Did you mean cat?)';",
        ),
        Error(
            "positive_integer",
            "Number.isInteger(limit)",
            "Number.isFinite(limit)",
            r"return f('cab',['cat','cap'],{limit:1.5})==='\n(Did you mean one of cap, cat?)';",
        ),
        Error("option_marker", "word.startsWith('--')", "false", r"return f('--x',['--y'])==='';"),
    ),
    "reverse": (
        Error(
            "empty",
            "typeof hunk.section === 'string'",
            "hunk.section && typeof hunk.section === 'string'",
            "return head('').section==='';",
        ),
        Error(
            "type",
            "typeof hunk.section === 'string'",
            "hunk.section !== undefined",
            "return !Object.hasOwn(head(1),'section');",
        ),
        Error(
            "metadata",
            "newHeader: structuredPatch.oldHeader",
            "newHeader: structuredPatch.newHeader",
            """const p={...patch('m'),oldHeader:'old',newHeader:'new'};return flip(p).newHeader==='old';""",
        ),
    ),
    "endings": (
        Error(
            "arrays",
            "return patch.map(function (p) { return winToUnix(p); });",
            "return patch.slice();",
            "return n([a,b],'lf')[0].hunks[0].lines[0]==='+a';",
        ),
        Error(
            "mixed_unix", "return !patch.some(", "return !patch.every(", "return !isUnix([a,b]);"
        ),
        Error("mixed_windows", "&& patch.every(", "&& patch.some(", "return !isWin([a,b]);"),
    ),
}


def questions(k: str) -> dict[str, str]:
    return {e.name: SETUP[k] + "\n" + e.test for e in EDITS[k]}
