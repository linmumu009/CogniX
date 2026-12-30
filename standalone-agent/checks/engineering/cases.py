"""Maintenance tickets and independent, black-box checks for a fixed JavaScript surface."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

Suite = dict[str, str]


@dataclass(frozen=True)
class Ticket:
    request: str
    quick: Suite
    public: Suite
    private: Suite

    def exposed(self) -> Suite:
        return {**self.quick, **self.public}


def suite(head: str, **examples: str) -> Suite:
    return {name: head + "\n" + s for name, s in examples.items()}


def case(request: str, head: str, quick: Suite, public: Suite, private: Suite) -> Ticket:
    assert len({*quick, *public, *private}) == sum(map(len, (quick, public, private)))

    def build(examples: Suite) -> Suite:
        return suite(head, **examples)

    return Ticket(request, build(quick), build(public), build(private))


def pilot() -> Ticket:
    return case(
        "Change validateMarks so each returned stroke owns a deep copy of its points. Keep all existing validation, shape and limits.",
        """const {validateMarks:v}=load('whiteboard.cjs');
        const input=[{type:'stroke',color:'ink',points:[[0,1000],[7,9]]}];""",
        {"separate_outer": "return v(input)[0].points!==input[0].points;"},
        {
            "inner_copy": "let b=v(input);input[0].points[1][1]=42;return b[0].points[1][1]===9;",
            "bounds": "input[0].points.push([1001,1]);return rejects(()=>v(input));",
        },
        {
            "shape": "return same(v(input),input) && rejects(()=>v(Array(401).fill(input[0])));",
            "empty": "return rejects(()=>v([{type:'stroke',color:'ink',points:[]}]));",
        },
    )


def race() -> Ticket:
    return case(
        "The same source object may be offered twice, even frozen. Fix stale replies in createComposerPrediction. Give each invocation a distinct identity. Never mutate or trust source.text. Only the newest successful prediction may appear or be inserted. Preserve cancellation, hiding and keyboard behaviour. Pass the original source object to eligible, including in sync. An old rejection must not clear a newer pending request.",
        """const {createComposerPrediction}=load('composer-prediction.js');
        const pending=[], events=[];
        globalThis.Event=class { constructor(t){this.type=t;} };
        const prompt={value:'',placeholder:'base',removeAttribute(){},addEventListener(){},setAttribute(){},
          focus(){},setSelectionRange(){},dispatchEvent(e){events.push(e.type);}};
        const accept={hidden:true,addEventListener(){},setAttribute(){}};
        const api=createComposerPrediction({prompt,accept,label:()=> 'use',placeholder:()=> 'base',
          eligible:()=>true,predict:(a,b,c)=>{if(!c){events.push('cancel');return Promise.resolve();}
          return new Promise((ok,no)=>pending.push({ok,no}));}});
        const s={runId:'r',replyId:'1'};
        const tab=()=>api.key({key:'Tab',preventDefault(){events.push('prevent');}});""",
        {
            "same_source_overlap": """const a=api.offer(s),b=api.offer(s);
          pending[1].ok('new');await b;pending[0].ok('old');await a;
          return prompt.placeholder==='new'&&!accept.hidden;"""
        },
        {
            "readonly": "Object.freeze(s);const a=api.offer(s);pending[0].ok('v');await a;tab();return prompt.value==='v' && accept.hidden;",
            "cancel_pending": "const a=api.offer(s);api.clear();pending[0].ok('late');await a;return accept.hidden&&events.includes('cancel');",
        },
        {
            "pending_text": "s.text='ghost';const a=api.offer(s);tab();pending[0].ok('v');await a;return !prompt.value&&prompt.placeholder==='v'&&s.text==='ghost';",
            "old_reject": "const a=api.offer(s),b=api.offer(s);pending[0].no();await a;pending[1].ok('right');await b;tab();return prompt.value==='right'&&!('text' in s)&&same(events,['cancel','input','prevent']);",
            "new_input": "const a=api.offer(s);prompt.value='draft';pending[0].ok('x');await a;tab();return prompt.value==='draft'&&accept.hidden;",
        },
    )


def search() -> Ticket:
    return case(
        "Fix a stale search count. localIndex accepts a reusable WeakMap across searches. On each call refresh an entry if either the text or the literal query differs, including different-length queries. Continue to reuse the very same checkpoints array on an unchanged query/text. Preserve literal Unicode matching, offsets, stride, locate and resultNumber. No DOM changes.",
        """const {localIndex:index,locate,resultNumber}=load('chat-search.js');
           const cache=new WeakMap(); const msg={id:'m',text:'a a BBB bbb'};
           const go=q=>index([msg],q,cache);""",
        {"reused_query_cache": "go('a');return go('b').total===6;"},
        {
            "same_query": "const a=go('a');return go('a').groups[0].checkpoints===a.groups[0].checkpoints;",
            "new_text": "go('b');msg.text='b';return go('b').total===1;",
        },
        {
            "zero_then_hits": "go('none');return go('a').total===2&&go('').total===0&&go('BB').total===2;",
            "unicode": "msg.text='🐋.KK.';go('🐋');let k=go('k');return k.total===2&&locate(k,1,'k').offset===4&&go('.').total===2;",
            "stride": "msg.text='a:xyz;'.repeat(399);go('a');const ix=go('xyz');return locate(ix,266,'xyz').offset===1598&&resultNumber(ix,'m',1598,'xyz')===266&&ix.groups[0].checkpoints.length===4;",
        },
    )


def queue() -> Ticket:
    return case(
        "Migrate both desktop and renderer to queue tails without breaking old chats. Export followups(reply) giving truthy queuedFollowup then truthy queuedTail entries, ignore malformed non-array tails. hasQueuedInput and recoverable must include nonempty tails. Export readyFollowup(reply): return the original head only when present, no queuedSteer and no entry has a truthy delivery or mode 'native', else null. In attachmentOwners visit message, steer, head, tail items, timeline in this order, only owners with attachment arrays. Preserve existing API and identity.",
        """const m=load('conversation-turn.js'), a=load('chat-attachments.cjs');
        const item=n=>({id:n,attachments:[n]});
        const h=item(3),t=item(4),r={...item(1),status:'done',queuedFollowup:h,queuedTail:[t],timeline:[item(5)]};""",
        {
            "head_then_tail": "return same(m.followups(r),[h,t])&&m.readyFollowup(r)===h;",
            "tail_in_attachments": "return a.attachmentOwners(r).includes(t);",
        },
        {
            "tail_only": "delete r.queuedFollowup;return m.hasQueuedInput(r)&&m.recoverable(r)&&m.readyFollowup(r)===null;",
            "uncertain": "t.delivery='uncertain';return m.readyFollowup(r)===null;",
        },
        {
            "preserve_order": "r.queuedSteer=item(2);return same(a.chatAttachments({draftFiles:[0],messages:[r]}),[0,1,2,3,4,5])&&m.readyFollowup(r)===null;",
            "legacy": "r.queuedTail='not-an-array';return m.followups(r).length===1&&m.readyFollowup(r)===h&&same(a.chatAttachments({messages:[r]}),[1,3,5]);",
            "native_tail": "r.queuedTail=[null,t];t.mode='native';return m.readyFollowup(r)===null&&m.followups(r)[1]===t&&same(m.followups(),[]);",
            "terminal_only": "delete r.queuedFollowup;r.status='pending';return !m.recoverable(r)&&m.activeReply({messages:[{...r,role:'assistant'}]}).id===1;",
        },
    )


CARDS = """const c=load('flashcards-model.js'),q=load('quiz-model.js');
const questions=[{options:['A','B']},{options:['x','y','z']}];"""


def rounds() -> Ticket:
    return case(
        "Remove duplicated round order validation in flashcards and quiz. Export cards.checkedOrder(order,size) which returns a new array or throws for invalid orders. Require a dense non-empty unique list of integer IDs in [0,size), subsets allowed. Reject holes even if Array.every skips them. Both validateRound function bodies must call this helper by name (in quiz as cards.checkedOrder), return independent copies and keep their own result/answer validation, including quiz answers indexed by the displayed order. Keep all old exports.",
        CARDS,
        {
            "export_copy": "const order=[1];return c.checkedOrder(order,2)!==order&&same(c.checkedOrder(order,2),order);",
            "quiz_hole": "return rejects(()=>q.validateRound({order:Array(1),answers:[]},questions));",
        },
        {
            "bad_order": "return [[1,1],[],[1.2],[-1],[2],Array(1)].every(x=>rejects(()=>c.checkedOrder(x,2)));",
            "answer_by_order": "return q.validateRound({order:[1,0],answers:[2]},questions).answers[0]===2&&rejects(()=>q.validateRound({order:[0],answers:[2]},questions));",
        },
        {
            "use_shared": "return /\\.checkedOrder\\s*\\(/.test(q.validateRound.toString()) && /checkedOrder\\s*\\(/.test(c.validateRound.toString());",
            "cards_revealed": "return rejects(()=>c.validateRound({order:[0],results:[true],revealed:true},1))&&rejects(()=>c.validateRound({order:Array(1),results:[],revealed:false},1));",
            "copy_round": "const r={order:[1],results:[false],revealed:false};const a=c.validateRound(r,2);r.results[0]=true;return a.results[0]===false&&a.order!==r.order&&typeof c.shuffle==='function'&&typeof q.fromReply==='function';",
        },
    )


def imports() -> tuple[Ticket, Ticket]:
    a = case(
        "Implement version 2 flashcard import in cards.decode, preserving v1. v2 contains {version:2,rows:[{q,a},...]}. Return normalized {front,back} through existing deck validation. Reject invalid rows, unsupported versions, missing or empty input and over-limit decks. No changes to the quiz format yet.",
        CARDS
        + """const read=obj=>c.decode(JSON.stringify(obj)), good={version:2,rows:[{q:' Q ',a:' A '}]};""",
        {"v2": "return same(read(good),[{front:'Q',back:'A'}]);"},
        {
            "bad_rows": "return [null,{},[],[null],[{q:' ',a:'x'}]].every(rows=>rejects(()=>read({version:2,rows})));",
            "v1": "return same(read({version:1,cards:[{front:'A',back:'B'}]}),[{front:'A',back:'B'}]);",
        },
        {
            "limits": "return rejects(()=>read({...good,rows:Array(41).fill(good.rows[0])}))&&rejects(()=>read({...good,version:'2'}));",
            "normalize_newlines": r"return read({version:2,rows:[{q:'a\r\nb',a:'yes'}]})[0].front==='a\nb'&&rejects(()=>q.decode(JSON.stringify(good)));",
        },
    )
    b = case(
        "Now extend v2 to quiz.decode. Keep flashcard v2, keep both v1 formats. Quiz v2 rows are {q,choices,answer} with a ONE-based integer answer (no strings or coercion). Normalize via quiz deck and return {prompt,options,correct} with zero-based correct. Validate as strictly as for existing decks. Add export cards.readRows(text) for the common v2 JSON envelope: it returns the raw rows array for numeric version 2 and rejects missing/empty/non-array rows and other versions. Call readRows by name in both decode bodies.",
        CARDS
        + """const qq={q:' pick ',choices:[' X ','B','C'],answer:3};
        const quiz=(row)=>q.decode(JSON.stringify({version:2,rows:[row]}));
        const wrap=rows=>JSON.stringify({version:2,rows});""",
        {
            "v2_quiz": "return same(quiz(qq),[{prompt:'pick',options:['X','B','C'],correct:2}]);",
            "expose_rows": "return same(c.readRows(wrap([qq])),[qq]);",
        },
        {
            "ambiguous_answer": "return ['2',0,-1,null,2.5,4].every(answer=>rejects(()=>quiz({...qq,answer})));",
            "card_compat": "return c.decode(wrap([{q:' a',a:'b'}]))[0].front==='a';",
        },
        {
            "envelope": 'return [[],{},null,undefined].every(x=>rejects(()=>c.readRows(wrap(x))))&&rejects(()=>c.readRows(\'{"version":1,"rows":[1]}\'));',
            "quiz_roundtrip": "const d={prompt:'p',options:['A','B'],correct:1};return same(q.decode(JSON.stringify({version:1,questions:[d]})),[d])&&rejects(()=>quiz({...qq,choices:['a','A','z']}));",
            "limits": "return rejects(()=>q.decode(wrap(Array(31).fill(qq))))&&rejects(()=>quiz({...qq,answer:true}))&&rejects(()=>c.decode(wrap([{q:'',a:'1'}])));",
            "shared_helper": "return [c.decode,q.decode].every(f=>f.toString().includes('readRows'));",
            "v1_cards": "return c.decode(JSON.stringify({version:1,cards:[{front:'p',back:'r'}]}))[0].back==='r';",
        },
    )
    return a, b


SYNC = """const s=load('conversation-sync.js');
const state=(settings={})=>({chats:[],modelDefaults:{},...settings});
const copy=x=>JSON.parse(JSON.stringify(x));
const merge=(base,a,b)=>s.apply(b,copy(s.diff(base,a)));"""


def merge() -> tuple[Ticket, Ticket]:
    a = case(
        "Support concurrent desktop edits to top-level colorOverrides, a flat object. Take its keys through diff/apply independently like modelDefaults. Merge a serialized patch onto a later state without losing unrelated keys. Removal of a key deletes only that key. Missing colorOverrides means {}. Preserve unrelated settings, avoid mutating inputs, and keep no-op diff null.",
        SYNC
        + """const base=state({colorOverrides:{a:1,b:2}});
        const local=state({colorOverrides:{a:3,b:2}}),later=state({colorOverrides:{a:1,b:7,c:8}});""",
        {
            "two_windows": "const out=merge(base,local,later).colorOverrides;return out.a===3&&out.b===7&&out.c===8;"
        },
        {
            "unset": "const out=merge(base,state({colorOverrides:{b:2}}),later);return !('a' in out.colorOverrides)&&out.colorOverrides.b===7;"
        },
        {
            "empty_to_filled": "const r=merge(state(),state({colorOverrides:{a:1}}),state({colorOverrides:{b:2}}));return r.colorOverrides.a===1&&r.colorOverrides.b===2;",
            "no_mutation": "const f=JSON.stringify(later);merge(base,local,later);return f===JSON.stringify(later)&&s.diff(base,copy(base))===null;",
        },
    )
    b = case(
        "Extend the same independent merge to per-chat flat viewPrefs. Concurrent nested changes on different keys of the same chat must merge (including additions/removals), even with message changes. Preserve chat IDs, never resurrect a concurrently deleted chat, leave absent prefs alone for unrelated edits, keep colorOverrides, drafts and secondary-window selected semantics. diff/apply still use JSON-roundtrippable patches.",
        SYNC
        + """const chat=(p,t='old')=>({id:'c',messages:[{id:'m',text:t}],viewPrefs:p});
        const w=(p,t)=>state({chats:[chat(p,t)]});
        const r=merge(w({x:1,y:2}),w({x:3,y:2},'new'),w({x:1,y:5,z:6})).chats[0];""",
        {
            "nested": "return r.viewPrefs.x===3&&r.viewPrefs.y===5&&r.viewPrefs.z===6&&r.messages[0].text==='new';"
        },
        {
            "delete": "return !merge(w({x:1}),w({x:2}),state()).chats.length;",
            "keep_colors": "return merge(state(),state({colorOverrides:{x:1}}),state({colorOverrides:{y:2}})).colorOverrides.y===2;",
        },
        {
            "remove_and_keep": "const row=merge(w({a:1}),w({}),w({a:1,b:2})).chats[0];return !('a' in row.viewPrefs)&&row.viewPrefs.b===2;",
            "no_spurious_prefs": "let x=w(undefined),y=w(undefined,'z');return !('viewPrefs' in merge(copy(x),copy(y),copy(x)).chats[0]);",
            "selection": "const a=w({a:1}),b=w({a:2});a.selected='old';b.selected='new';return s.apply(a,s.diff(a,b),{primary:false}).selected==='old';",
            "multiple": "const a=w({x:1}),b=w({x:2}),c=w({x:1,q:2});for(const e of [a,b,c])e.chats.push({...chat({x:9}),id:'d'});const t=merge(a,b,c);return t.chats[1].viewPrefs.x===9&&t.chats[0].viewPrefs.q===2;",
        },
    )
    return a, b


ANCHOR = """const {reanchor}=load('page-edits.js');
const anchor=(before,after,quote,start,range)=>reanchor([{start,quote}],before,after,range)[0].start;"""


def anchors() -> tuple[Ticket, Ticket]:
    a = case(
        "Extend reanchor in page-edits. When a previously attached note would become detached by the existing algorithm and its nonempty quote has exactly one literal match in the new text, reattach at that offset. Include overlapping matches when checking uniqueness. Never revive already detached notes. Preserve existing prefix, suffix and explicit range behaviour for survivors.",
        ANCHOR,
        {"moved": "return anchor('abcXYZdef','XYZabcdef','XYZ',3)===0;"},
        {
            "detached": "return anchor('b','abc','abc',null)===null;",
            "overlap": "return anchor('!!aa!!','aaa','aa',2)===null;",
        },
        {
            "literal": "return anchor('x.*y','.*','.*',1)===0;",
            "known_range": "return anchor('apple','appleapple','apple',0,{start:0,end:0})===5;",
        },
    )
    b = case(
        "Requirement changed: automatic reattachment is now OPT IN, only note.trackMoves === true. Default or false must retain original detachment behaviour. Also only reattach if the original non-null start actually matched that quote before editing. Keep exact unique (including overlap) matching for opted-in notes. Preserve existing prefix/suffix and explicit range precedence. Do not mutate notes or discard metadata.",
        ANCHOR
        + """const move=(flag,start=3)=>reanchor([{quote:'XYZ',start,trackMoves:flag}], 'abcXYZdef','XYZabcdef')[0].start;""",
        {
            "default_off": "return anchor('abcXYZdef','XYZabcdef','XYZ',3)===null;",
            "opted_in": "return move(true)===0;",
        },
        {
            "invalid_origin": "return move(true,2)===null&&move(true,null)===null;",
            "exact_flag": "return move(false)===null&&move(1)===null;",
        },
        {
            "overlap": "return reanchor([{quote:'aa',start:2,trackMoves:true}],'!!aa!!','aaa')[0].start===null;",
            "precedence": "return anchor('apple','appleapple','apple',0,{start:0,end:0})===5;",
            "metadata": "const n={start:1,quote:'.*',trackMoves:true,id:'t'};const x=reanchor([n],'a.*b','.*')[0];return n.start===1&&x.id==='t'&&x.start===0;",
        },
    )
    return a, b


HISTORY = """const {createPromptHistory}=load('composer-history.js');
function run(words,keys,opts){
 const e={value:'draft',selectionStart:0,selectionEnd:0,scrollTop:3,scrollHeight:5,
   setSelectionRange(a,b){this.selectionStart=a;this.selectionEnd=b;}};
 const h=createPromptHistory(e,opts), chat={id:1,draft:'draft'};
 const messages=()=>words.map(t=>typeof t==='string'?{role:'user',text:t}:t);
 return keys.split('').map(k=>{
   const key={u:'ArrowUp',d:'ArrowDown',e:'Escape'}[k];
   h.key({key,preventDefault(){}},chat,messages);return e.value;
 });
}"""


def recall() -> tuple[Ticket, Ticket]:
    a = case(
        "Improve createPromptHistory. Deduplicate eligible prompt strings globally, keeping only the newest occurrence of each exact string. Keep their chronological order so Up visits newest first. Preserve original draft restoration via Escape and Down. Keep whitespace and the existing attachment filtering.",
        HISTORY,
        {"global": "return same(run(['a','b','a'],'uuu'),['a','b','b']);"},
        {"restore": "return same(run(['a','a'],'uud'),['a','a','draft']);"},
        {
            "exact": "return same(run([' A','A',' A'],'uue'),[' A','A','draft']);",
            "attachment": "return run(['a',{role:'user',text:'请阅读所附文件。',files:['file']}],'u')[0]==='a';",
        },
    )
    b = case(
        "Revision: global dedup loses meaningful repeats. Collapse only ADJACENT identical eligible prompts after filtering. Extend createPromptHistory(input, options) with optional positive integer options.limit. Keep the newest limit entries AFTER collapsing. Ignore invalid limits and allow options to be absent. Preserve whitespace, filtering, and restoring the draft.",
        HISTORY,
        {
            "nonadjacent": "return same(run(['a','b','a'],'uuu'),['a','b','a']);",
            "limit": "return same(run(['a','b','c'],'uuu',{limit:2}),['c','b','b']);",
        },
        {"collapse_first": "return same(run(['a','b','b'],'uuu',{limit:2}),['b','a','a']);"},
        {
            "invalid": "return [0,-2,'1',1.5].every(limit=>run(['a','b'],'uu',{limit})[1]==='a');",
            "filter_first": "return same(run(['a','b',{role:'assistant',text:'answer'},'b'],'uue'),['b','a','draft']);",
            "draft": "return same(run(['a','b','a'],'uudde'),['a','b','a','draft','draft']);",
        },
    )
    return a, b


def step() -> Ticket:
    return case(
        "Fix StepInputs.submit queue handoff. A transfer with original data gets rolled back on rejection. If control fails with error.deliveryUncertain truthy, mark transfer.original.item.delivery='uncertain' before rolling it back. Clean up lease.steerTransferId on success or failure only if it still equals this queued id. Preserve original errors and delivery-wins-race behaviour (no rollback or error after delivery).",
        """const {StepInputs}=load('step-inputs.cjs');
        async function attempt(mode){
          const lease={nativeQueue:true,steerTransferId:'id'},original={item:{}},calls=[];
          const s=new StepInputs({async queue(op,t){calls.push({op,transfer:t,mark:t.original?.item.delivery});
            if(op.action==='add'){t.original=original;return {id:'id',text:'ok'};}}},{chatId:'c'},lease,'r');
          const err=Object.assign(Error('no'),{deliveryUncertain:mode!=='normal'});
          let cause;
          try{await s.submit({replyId:'r',type:'steer',text:'t'},async()=>{
            if(mode==='next')lease.steerTransferId='next';
            if(mode==='race')s.event({type:'nativeDelivery',inputId:'id',mode:'steer'});
            if(mode!=='ok') throw err;});}catch(e){cause=e;}
          return {lease,calls,original,cause,err};
        }""",
        {
            "unknown": "const r=await attempt('lost');return r.calls[1].mark==='uncertain'&&r.cause===r.err;"
        },
        {
            "release": "return !('steerTransferId' in (await attempt('ok')).lease);",
            "ordinary_rejection": "const r=await attempt('normal');return r.cause===r.err&&r.calls[1].mark===undefined&&!r.lease.steerTransferId;",
        },
        {
            "race": "const r=await attempt('race');return !r.cause&&r.calls.length===1&&!r.lease.steerTransferId&&!r.original.item.delivery;",
            "changed_lease": "const r=await attempt('next');return r.lease.steerTransferId==='next'&&r.calls[1].transfer.original===r.original&&r.calls[1].transfer.rollback===true;",
        },
    )


def notice() -> Ticket:
    return case(
        r"""Export unknownProtocolMessages(emit,protocol) alongside the existing reader. Return a per-instance callback (name,kind='event') to emit at most eight distinct details. Only accept a string name matching /^[a-z][a-z0-9_.:/-]{0,99}$/i, otherwise use '<unknown>'. Detail is 'protocol · kind · identifier'. Deduplicate by detail. Emit exactly {type:'step',id:'protocol:'+protocol+':'+oneBasedIndex,kind:'status',status:'done',reason:'unknownProtocolMessage',title:'CLI 已跳过未识别的协议消息',detail}. Keep readProtocolLines unchanged.""",
        """const p=load('protocol-lines.cjs'); const events=[];
        const report=p.unknownProtocolMessages(e=>events.push(e),'RPC');""",
        {
            "notice": "report('turn/future');report('turn/future');return events.length===1&&events[0].detail==='RPC · event · turn/future';"
        },
        {
            "limit": "for(let i=0;i<10;i++)report('e'+i);return events.length===8&&events[7].id==='protocol:RPC:8';",
            "safe": "report({note:'x'});report('not valid');return events.length===1&&events[0].detail.endsWith('<unknown>');",
        },
        {
            "fields": "report('A.b:c_d-1/2','request');const e=events[0];return e.detail==='RPC · request · A.b:c_d-1/2'&&e.type==='step'&&e.status==='done'&&e.kind==='status'&&e.reason==='unknownProtocolMessage'&&e.title==='CLI 已跳过未识别的协议消息'&&Object.keys(e).length===7&&typeof p.readProtocolLines==='function';",
            "per_instance": "report('x');report('x','request');p.unknownProtocolMessages(e=>events.push(e),'RPC')('x');return events.length===3&&events[2].id==='protocol:RPC:1';",
            "length": "report('a'.repeat(101));report('1x');report('a'.repeat(100));return events.length===2&&events[0].detail.endsWith('<unknown>')&&events[1].detail.endsWith('a'.repeat(100));",
        },
    )


def docs() -> Ticket:
    return case(
        "Generalize conversation-sync.js acknowledgement handling for multimodal drafts. In acknowledgedDraftImages collect distinct inline URLs for kind image OR document only. Durable hash-only references can have any kind. Do not include unacknowledged URLs. In asReferences use the given URL-to-hash map regardless of file kind, strip dataUrl only for mapped entries, preserve metadata and avoid mutation. Keep rebase and existing exports.",
        SYNC
        + """let seen=0;globalThis.atob=x=>x;globalThis.crypto={subtle:{digest:async(alg,x)=>{seen++;return x;}}};
        const doc={kind:'document',dataUrl:'data:,a',name:'A'},image={kind:'image',dataUrl:'data:,b'};
        const ack=items=>s.acknowledgedDraftImages(items,[{kind:'entry',imageHash:'61'},{imageHash:'62'}]);""",
        {
            "doc_hash": "return (await ack([doc])).get(doc.dataUrl)==='61';",
            "replace": "const v=s.asReferences([doc],new Map([[doc.dataUrl,'x']]))[0];return v.imageHash==='x'&&!v.dataUrl&&v.name==='A';",
        },
        {
            "unique": "return (await ack([doc,doc,image])).size===2&&seen===2;",
            "keep_unknown": "return s.asReferences([doc],new Map([['other','z']]))[0]===doc;",
        },
        {
            "exclude": "const v=await ack([{...doc,kind:'misc'},{...image,dataUrl:'data:,z'}]);return !v.size&&seen===1;",
            "no_inline_receipt": "return !(await s.acknowledgedDraftImages([doc],[{...doc,imageHash:'61'}])).size;",
            "nonmutation": "const a={...doc,kind:'file'};return s.asReferences([a],new Map([[doc.dataUrl,'61']]))[0].imageHash==='61'&&a.dataUrl===doc.dataUrl;",
        },
    )


def quiz() -> Ticket:
    return case(
        "Fix quiz.fromReply where a long answer is cut between the UTF-16 surrogate halves of an emoji. Clip the correct answer to the longest whole-code-point prefix fitting maxOption UTF-16 units. Preserve card and quiz validation limits and all exports. Keep the unmodified existing policy of skipping overlong distractors, avoiding NFKC/case duplicates, and using a blank second choice if needed. Do not change flashcard behaviour.",
        CARDS
        + r"""const build=(a,b='blue')=>q.fromReply('Q: one\nA: '+a+'\nQ: two\nA: '+b,'prompt');
        const answer=t=>t.options[t.correct];Math.random=()=>0.25;""",
        {"surrogate": "const p='x'.repeat(599);return answer(build(p+'🧭z')[0])===p;"},
        {
            "fits": "const p='x'.repeat(598)+'🧭';return answer(build(p+'!')[0])===p;",
            "regular": "return answer(build('red')[0])==='red';",
        },
        {
            "distractor": "const row=build('yes','a'.repeat(601))[0];return row.options.includes('')&&answer(row)==='yes';",
            "normalize": "return build('blue','ＢＬＵＥ')[0].options.includes('');",
            "many": "const p='🧭'.repeat(300);return answer(build(p+'xyz')[0])===p&&q.maxOption===600&&c.maxBack===1200;",
        },
    )


FACTORIES: dict[str, Callable[[], Ticket | tuple[Ticket, ...]]] = {
    "pilot": pilot,
    "race": race,
    "search": search,
    "queue": queue,
    "rounds": rounds,
    "import": imports,
    "merge": merge,
    "anchors": anchors,
    "recall": recall,
    "step": step,
    "notice": notice,
    "docs": docs,
    "quiz": quiz,
}

GROUPS = {
    "defect": ("race", "search"),
    "refactor": ("queue", "rounds"),
    "milestone": ("import", "merge"),
    "revision": ("anchors", "recall"),
    "interruption": ("step", "notice"),
    "boundary": ("docs", "quiz"),
}


def tickets(name: str) -> tuple[Ticket, ...]:
    tasks = FACTORIES[name]()
    if name == "pilot":
        assert isinstance(tasks, Ticket)
        return (tasks,)
    from .properties import CASES

    result = []
    for i, task in enumerate(tasks if isinstance(tasks, tuple) else (tasks,)):
        key, body = CASES[name, i]
        if key in task.private or key in task.exposed():
            raise ValueError("duplicate test name")
        result.append(Ticket(task.request, task.quick, task.public, {**task.private, key: body}))
    return tuple(result)
