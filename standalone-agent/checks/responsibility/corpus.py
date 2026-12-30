"""Requests and three disjoint sets of observations. Test names never enter the agent API."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from checks.engineering.design import scopes
from checks.engineering.origins import snapshot as old
from checks.engineering_edges import queue, rounds
from checks.engineering_review.source import sources
from responsibility.lab import Change, Files
from .sources import modules, caller, MODULES

HISTORY = {
    "queue": ("b30-queue-independent", "b30-queue-zcode"),
    "step": ("b17-step-plain", "b17-step-independent"),
    "rounds": ("b28-rounds-zcode", "b28-rounds-independent"),
}
ALL = (*MODULES, *HISTORY)


@dataclass(frozen=True)
class Ticket:
    request: str
    base: Files
    context: str
    public: Files
    fixed: Files
    hidden: Files

    def change(self, files: Files) -> Change:
        return Change(self.request, self.base, files, self.public, self.context)


def ticket(
    key: str, request: str, fixture: str, accept: Files, extra: Files, blind: Files
) -> Ticket:
    def suite(values: Files) -> Files:
        return {name: fixture + "\n" + src for name, src in values.items()}

    if (
        len(extra) != 4
        or len(blind) < 4
        or len(set(accept) | set(extra) | set(blind)) != len(accept) + len(extra) + len(blind)
    ):
        raise ValueError("check the three suites: " + key)
    return Ticket(request, modules(key), caller(key), suite(accept), suite(extra), suite(blind))


def owners() -> Ticket:
    return ticket(
        "owners",
        "Add an optional second argument to chatAttachments. Omit draft files only when options.includeDraft is exactly false. Keep all other behaviour of both exports for existing callers.",
        """const {attachmentOwners:own,chatAttachments:all}=load('chat-attachments.cjs');
const a={name:'a'}, b={name:'b'}, m={attachments:[b]}, c={draftFiles:[a],messages:[m]};
const skip={includeDraft:false};""",
        {
            "skip": "return same(all(c,skip),[b]);",
            "default": "return same(all(c),[a,b]) && same(all({}),[]);",
        },
        {
            "strict_flag": "return [undefined,null,0,true].every(includeDraft=>all(c,{includeDraft}).length===2);",
            "timeline": "m.timeline=[{attachments:[a]},{text:'x'}];return same(all(c,skip),[b,a]);",
            "multiple": "c.messages.push({attachments:[]},{attachments:[a]});return same(all(c,skip),[b,a]);",
            "identity": "return own(m)[0]===m && all(c,skip)[0]===b && all(c)[0]===a;",
        },
        {
            "pending": "m.queuedSteer={attachments:[a]};m.queuedFollowup={attachments:[b]};m.queuedTail=[{attachments:[a,b]}];m.timeline=[{attachments:[a]}];return same(all(c,skip),[b,a,b,a,b,a]);",
            "linked": "m.queuedTail=[{attachments:[a]}];const t=m.queuedTail[0];own(m)[1].attachments=[];return !t.attachments.length;",
            "same_item": "c.messages.push(m);return all(c,skip).length===2&&all(c,skip).every(x=>x===b);",
            "shapes": "return same(all({draftFiles:'abc',messages:[null,{queuedTail:{},timeline:{}}]},skip),[])&&same(own(),[]);",
            "frozen": "Object.freeze(c.draftFiles);Object.freeze(m.attachments);Object.freeze(c);return all(c,skip)[0]===b&&all(c).length===2;",
        },
    )


def choice() -> Ticket:
    return ticket(
        "choice",
        "Support question.allowOther === false in choiceQuestions. Such questions preview isOther:false and accept only listed labels, including every element of a multi-select. Other questions still permit free text. Preserve the existing content format and API.",
        """const {choiceQuestions:make}=load('choice-questions.cjs');
const q={question:'Pick',header:'One',allowOther:false,options:[{label:'A',value:'red'},{label:'B',value:'blue'}]};
const answer=(f,a)=>f.respond({decision:'answer',answers:{answer_0:a}});
const f=make([q]);""",
        {
            "restricted": "return !f.preview[0].isOther&&rejects(()=>answer(f,'X'))&&answer(f,'A').content.answer==='A';",
            "open": "return answer(make([{...q,allowOther:true}]),'X').content.answer==='X';",
        },
        {
            "multiple": "const t=make([{...q,multiSelect:true}]);return rejects(()=>answer(t,['A','X']))&&same(answer(t,['A','B']).content.answer,['A','B']);",
            "native": "return answer(make([q],null,true),'B').content.answer==='blue';",
            "cancel": "return f.respond({decision:'cancel'}).action==='cancel'&&rejects(()=>answer(f,''));",
            "strict": "return [0,undefined,null].every(allowOther=>make([{...q,allowOther}]).preview[0].isOther);",
        },
        {
            "two_forms": "const t=make([q,{...q,question:'Other',options:[{label:'A',value:'second'}]}],null,true);const r=t.respond({decision:'answer',answers:{answer_0:'A',answer_1:'A'}});return r.content.answer_1==='second'&&r.content.answers.Pick==='red';",
            "native_many": "const t=make([{...q,multiSelect:true}],null,true);return same(answer(t,['B','A']).content.answer,['blue','red'])&&rejects(()=>answer(t,['A','A']));",
            "custom": "const t=make([{...q,allowOther:undefined,multiSelect:true}],null,true);return answer(t,['A','custom']).content.answers.Pick==='red, custom';",
            "mixed": "const t=make([q,{...q,question:'Next',allowOther:true}]);return t.preview[1].isOther&&rejects(()=>t.respond({decision:'answer',answers:{answer_0:'X',answer_1:'A'}}));",
            "preview": "return !('value' in f.preview[0].options[0])&&f.preview[0].options[0].description==='';",
        },
    )


def marks() -> Ticket:
    return ticket(
        "marks",
        "Add an optional stroke width to the whiteboard. In validateMarks, for strokes only, keep width when supplied and reject it unless it is an integer from 1 through 8. Treat undefined as omitted. Preserve the existing normalized shape and all other validation.",
        """const {validateMarks:v}=load('whiteboard.cjs');
const s={type:'stroke',color:'teal',points:[[0,5],[1000,15]]};
const n={type:'note',color:'ink',x:0,y:10,text:'ok'};""",
        {
            "width": "return same(v([{...s,width:3}]),[{...s,width:3}]);",
            "old": "return same(v([s,n]),[s,n])&&rejects(()=>v([{...s,width:0}]));",
        },
        {
            "endpoints": "return [1,8].every(width=>v([{...s,width}])[0].width===width);",
            "numeric": "return [null,1.5,'3',9].every(width=>rejects(()=>v([{...s,width}])));",
            "limit": "return rejects(()=>v(Array(401).fill(s)))&&rejects(()=>v([{...s,points:[[0,-2]]}]));",
            "note": "return same(v([{...n,width:10}]),[n]);",
        },
        {
            "joint": "const a={...s,points:Array(20000).fill([1,1])};return v([a,a]).length===2&&rejects(()=>v([a,n,{...a,width:1},s]));",
            "shape": "return same(v([{...s,width:6,transient:7,selected:true},{...s,temp:'y'}]),[{...s,width:6},s]);",
            "absent": "return !('width' in v([{...s,width:undefined}])[0]);",
            "domain": "return ['red',''].every(color=>rejects(()=>v([{...s,color,width:3}])))&&rejects(()=>v([{...s,width:2,points:[]}]));",
            "clean": "Object.freeze(s);return v([s])[0]!==s&&same(v([{...n,extra:true}]),[n]);",
        },
    )


def zoom() -> Ticket:
    return ticket(
        "zoom",
        "Accept two extra stored interface font aliases compact and poster, corresponding to 8.5 and 16.5. Recognize them exactly as existing aliases, including dark settings. Keep old profiles rendering the same way and do not relax any other field.",
        """const {normalize:n,read:r,windowFont:w,fontZoom:z}=load('appearance.cjs');""",
        {
            "new": "return n('fontSize','compact')===8.5&&n('fontSize','poster')===16.5;",
            "dark": "return w(r({separateTypography:true,fontSizeDark:'poster'}),true).fontSize===16.5;",
        },
        {
            "prior": "return n('fontSize','small')===9.5&&n('fontSizeDark','extra-large')===13.5;",
            "other": "return n('codeSize','compact')===undefined&&n('bodySize','poster')===undefined;",
            "light": "const t=r({fontSize:'poster'});return t.fontSizeDark===16.5&&w(t,true).fontSize===16.5;",
            "zoom": "return z('compact')===8.5/10.5&&z('large')===12/10.5;",
        },
        {
            "read_old": "for(const fontSize of [9.5,'12','large','compact','poster']){const v=r({fontSize});if(v.bodySize!==Math.round(16*z(fontSize))||v.codeSize!==Math.round(14*z(fontSize)))return false}return true;",
            "explicit": "const s=r({fontSize:'poster',bodySize:17,codeSize:10,fontSizeDark:9,bodySizeDark:18});return s.bodySize===17&&s.bodySizeDark===18&&s.codeSizeDark===10&&w(s,true).fontSize===16.5;",
            "bounds": "return ['8.2','19',' Compact','POSTER','11.0'].every(v=>n('fontSizeDark',v)===undefined)&&n('fontSize','10.5')===10.5;",
            "inherit": "const x=r({fontSize:'large',codeSize:20,separateTypography:true});return w(x,true).fontSize===12&&x.codeSize===20&&x.codeSizeDark===20&&x.bodySizeDark===18;",
        },
    )


def history() -> Ticket:
    return ticket(
        "history",
        "Add an optional second argument {limit} to createPromptHistory. A positive integer retains just the latest limit eligible prompts when browsing starts. Otherwise do not limit. Keep navigation, preview and restoration semantics.",
        """const {createPromptHistory:make}=load('composer-history.js');
const input={selectionStart:0,selectionEnd:0,value:'draft',scrollTop:11,scrollHeight:100,setSelectionRange(a,b){this.selectionStart=a;this.selectionEnd=b;}};
const chat={id:'c',headId:'h',draft:'draft'};
const messages=['one','two','three'].map(text=>({text,role:'user'}));
const press=(h,key='ArrowUp',args={})=>h.key({key,preventDefault(){},...args},chat,()=>messages);
const h=make(input,{limit:2});""",
        {
            "bounded": "press(h);press(h);press(h);return input.value==='two';",
            "unchanged": "const x=make(input);press(x);press(x);press(x);return input.value==='one';",
        },
        {
            "restore": "press(h);press(h,'Escape');return input.value==='draft'&&input.selectionStart===0&&input.scrollTop===11;",
            "roles": "messages.push({role:'assistant',text:'answer'});press(h);press(h);return input.value==='two';",
            "editing": "press(h);input.value='edit';return h.preview(chat)===undefined;",
            "invalid": "const x=make(input,{limit:0});press(x);press(x);press(x);return input.value==='one';",
        },
        {
            "switch": "press(h);return h.preview({...chat,id:'other'})===undefined;",
            "new_head": "press(h);chat.headId='new';return h.preview(chat)===undefined&&press(h,'ArrowDown')===false;",
            "context": "press(h);chat.contextStart=2;return h.preview(chat)===undefined;",
            "candidates": "messages.push({role:'user',text:' '},{role:'user',text:'请阅读所附文件。',attachments:[1]});press(h);return input.value==='three';",
            "scope": "const x=make(input,{limit:1});if(press(x,'ArrowUp',{isComposing:true}))return false;press(x);press(x);if(input.value!=='three')return false;press(x,'ArrowDown');return input.value==='draft'&&input.scrollTop===11&&x.preview(chat)===undefined;",
        },
    )


def completion() -> Ticket:
    return ticket(
        "completion",
        "Support an optional format(text) callback when showing a nonempty eligible prediction. Show and insert its returned string, suppress empty output. Invoke it only if the result is still current and eligible. Preserve cancellation, keyboard handling and behaviour without format.",
        """const {createComposerPrediction:make}=load('composer-prediction.js');
globalThis.Event=class {constructor(type){this.type=type;}};
const events=[],waiting=[],calls=[];
const prompt={value:'',placeholder:'base',removeAttribute(){},addEventListener(){},setAttribute(){},focus(){},setSelectionRange(){},dispatchEvent(e){events.push(e.type);}};
const accept={hidden:true,addEventListener(){},setAttribute(){}};
const options={prompt,accept,label:()=> 'go',placeholder:()=> 'base',eligible:s=>!s.blocked,predict:(_r,_p,go)=>go?new Promise(ok=>waiting.push(ok)):(calls.push('cancel'),Promise.resolve())};
const a=make({...options,format:t=>(calls.push(t),t.trim())}),s={runId:'run',replyId:'r'};
const tab=(args={})=>a.key({key:'Tab',preventDefault(){events.push('prevent');},...args});""",
        {
            "show": "const t=a.offer(s);waiting[0](' hi ');await t;return prompt.placeholder==='hi'&&!accept.hidden;",
            "empty": "const t=a.offer(s);waiting[0]('  ');await t;return accept.hidden&&prompt.placeholder==='base';",
        },
        {
            "take": "const t=a.offer(s);waiting[0](' hi ');await t;tab();return prompt.value==='hi'&&accept.hidden&&same(events,['input','prevent']);",
            "cancel": "const t=a.offer(s);a.clear();waiting[0]('x');await t;return accept.hidden&&same(calls,['cancel']);",
            "disabled": "const t=a.offer(s);s.blocked=true;waiting[0]('x');await t;return accept.hidden&&!calls.length;",
            "original": "const x=make(options);const t=x.offer(s);waiting[0](' a ');await t;return prompt.placeholder===' a ';",
        },
        {
            "overlap": "const t=a.offer(s),u=a.offer({...s});waiting[1](' new ');await u;waiting[0](' old ');await t;return same(calls,['cancel',' new '])&&prompt.placeholder==='new';",
            "composition": "const t=a.offer(s);waiting[0](' y ');await t;tab({isComposing:true});tab({keyCode:229});tab({repeat:true});return !prompt.value&&!accept.hidden&&!events.length;",
            "typed": "const t=a.offer(s);prompt.value='draft';waiting[0](' z ');await t;return !calls.length&&accept.hidden&&prompt.value==='draft';",
            "escape": "const t=a.offer(s);waiting[0](' z ');await t;tab({key:'Escape'});return prompt.placeholder==='base'&&accept.hidden&&same(events,['prevent']);",
            "missing": "const t=a.offer(s);waiting[0](null);await t;return !calls.length&&accept.hidden;",
        },
    )


def notes() -> Ticket:
    return ticket(
        "notes",
        "Add an optional fifth callback onDetach(note) to reanchor. Notify exactly once for each newly detached note, passing the original object in input order. Do not notify for already detached notes. Retain existing positioning behaviour.",
        """const {reanchor:r}=load('page-edits.js');
const a={quote:'a',start:0},b={quote:'b',start:1},c={quote:'c',start:2},d={quote:'x',start:null};
const seen=[],note=x=>seen.push(x);""",
        {
            "detach": "const t=r([a,b,c],'abc','axc',null,note);return seen[0]===b&&seen.length===1&&t[1].start===null;",
            "untouched": "r([d],'a','z',null,note);return !seen.length;",
        },
        {
            "order": "r([c,b,a],'abc','',null,note);return seen.length===3&&seen[0]===c&&seen[2]===a;",
            "suffix": "return r([c],'abc','xabc',null,note)[0].start===3&&!seen.length;",
            "same": "const x=[a];return r(x,'abc','abc',null,note)===x&&!seen.length;",
            "insert": "const t=r([a,b],'ab','aab',{start:1,end:1},note);return t[0]===a&&t[1].start===2&&!seen.length;",
        },
        {
            "repeat": "const t=r([a],'aa','a',null,note);return t[0].start===null&&seen[0]===a;",
            "explicit": "const t=r([a],'aa','a',{start:1,end:2},note);return t[0]===a&&!seen.length;",
            "detached": "const out=r([d,b,c],'abc','a',null,note);return out[0]===d&&out[1].start===null&&seen[0]===b&&seen[1]===c&&seen.length===2;",
            "range": "const t=r([c],'abc','ac',{start:7,end:-2},note);return !seen.length&&t[0].start===1&&c.start===2;",
            "legacy": "return r([b],'abc','axc')[0].start===null&&b.start===1;",
        },
    )


def windows() -> Ticket:
    return ticket(
        "windows",
        "Add options.chatsOnly to apply. When exactly true, apply chat edits but ignore top-level settings and modelDefaults from the patch. Do not change the wire format. Preserve ordinary merge, conflict handling and rebase semantics.",
        """const {diff,apply,rebase}=load('conversation-sync.js');
const c={id:'c',title:'old',messages:[],headId:'h',draft:'old'};
const base={selected:'c',size:1,modelDefaults:{a:'model'},chats:[c]};
const next={...base,selected:'d',size:3,modelDefaults:{a:'new'},chats:[{...c,title:'mine'}]};
const p=diff(base,next);""",
        {
            "chat_only": "const v=apply(base,p,{chatsOnly:true});return v.size===1&&v.modelDefaults.a==='model'&&v.chats[0].title==='mine';",
            "all": "return same(apply(base,p),next);",
        },
        {
            "settings": "return same(apply(base,diff(base,{...base,size:2}),{chatsOnly:true}),base);",
            "secondary": "return apply(base,p,{primary:false}).selected==='c'&&apply(base,p,{chatsOnly:1}).size===3;",
            "gone": "return apply({...base,chats:[]},p,{chatsOnly:true}).chats.length===0;",
            "keep_head": "const x=diff(base,{...base,chats:[{...c,headId:'x'}]});return apply({...base,chats:[{...c,headId:'disk'}]},x).chats[0].headId==='disk';",
        },
        {
            "parallel": "const disk={...base,size:7,modelDefaults:{b:'z'},chats:[{...c,draft:'later'}]};const n=apply(disk,p,{chatsOnly:true});return n.chats[0].draft==='later'&&n.size===7&&same(n.modelDefaults,{b:'z'})&&disk.chats[0]!==c&&disk.chats[0].title==='old';",
            "selection": "const disk={...base,selected:'other'};const v=apply(disk,p,{primary:false,chatsOnly:false});return v.selected==='other'&&v.chats[0].title==='mine'&&v.size===3;",
            "protect": "const x=diff(base,{...base,chats:[{...c,headId:'x'}]});return apply(base,x,{protectedHead:()=>true,chatsOnly:true}).chats[0].headId==='h';",
            "conflict": "const disk={...base,chats:[{...c,draft:'remote'}]},x=diff(base,{...base,chats:[{...c,draft:'mine'}]});const r=rebase(disk,x,new Map(),{recoverDraft:d=>({...d,id:'saved'})});return r.chats.length===2&&r.chats[0].draft==='remote'&&r.chats[1].draft==='mine';",
            "files": "const b={...base,chats:[{...c,draftFiles:[{name:'a'}]}]},x=diff(b,base);return same(x.edits[0].oldFiles,[{name:'a'}])&&x.edits[0].oldDraft==='old';",
            "messages": "const t={...base,chats:[{...c,messages:[{id:'n',text:'new'}]}]};return same(apply(base,diff(base,t),{chatsOnly:true}),t)&&c.messages.length===0;",
        },
    )


@lru_cache(None)
def get(name: str) -> Ticket:
    from .libraries import EXT

    if name in HISTORY:
        return historical(name)
    return {
        **{
            f.__name__: f
            for f in (owners, choice, marks, zoom, history, completion, notes, windows)
        },
        **EXT,
    }[name]()


def historical(name: str) -> Ticket:
    spec = scopes(name)[0]
    private = spec.private.copy()
    context = caller(name)
    if name == "step":
        head = spec.exposed()["release"].split("return !('steerTransferId'")[0]
        fixed = {k: private.pop(k) for k in ("race", "changed_lease", "uncertain_without_original")}
        fixed["rollback"] = (
            head
            + """const r=await attempt('normal');
return r.calls.length===2&&r.calls[1].transfer.rollback&&r.calls[1].transfer.original===r.original;"""
        )
        private["success"] = (
            head
            + "const x=await attempt('ok');return !x.cause&&x.calls.length===1&&x.original.item.delivery===undefined;"
        )
        private["first_failure"] = (
            head
            + "const x=await attempt('lost');return x.calls.length===2&&x.calls[1].op.queueId==='id'&&x.lease.steerTransferId===undefined;"
        )
        private["delivery_late_error"] = (
            fixed["race"].replace("'id'", "'long-id'").replace("'steer'", "'follow_up'")
        )
    elif name == "queue":
        edge = queue()
        fixed = {
            "delivered": edge["head"],
            "later": edge["tail_value"],
            "array_shape": private.pop("mixed_tail"),
            "prior_head": private.pop("legacy"),
        }
        private["entry_identity"] = edge["tail_item"]
        private["two_later"] = (
            edge["tail_item"]
            .replace("tail=[item]", "tail=[item,{id:'third'}]")
            .replace(
                "return reply.queuedTail?.[0]===item",
                "return reply.queuedTail?.length===2&&reply.queuedTail?.[0]===item",
            )
        )
        context += "\nExample fixture:\n" + sources()["turn_setup"]
    else:
        edge = rounds()
        fixed = {k: edge[k] for k in ("card_order", "quiz_order")}
        fixed.update({k: private.pop(k) for k in ("copy_round", "dense_domain")})
        private.update({k: edge[k] for k in ("card_payload", "quiz_payload")})
        private["bad_id"] = edge["card_order"].replace("duplicate=[0,0]", "duplicate=[3]")
    return Ticket(spec.request, old(name), context, spec.exposed(), fixed, private)
