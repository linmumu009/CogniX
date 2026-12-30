"""Additional holdouts across input combinations, independent of reference patch text."""

from __future__ import annotations

from .cases import ANCHOR, CARDS, HISTORY, SYNC


def history(second: bool) -> str:
    rule = (
        "xs.filter((x,i)=>xs[i-1]!==x).slice(-3)"
        if second
        else "xs.filter((x,i)=>xs.lastIndexOf(x)===i)"
    )
    options = "{limit:3}" if second else "undefined"
    return (
        HISTORY
        + """
    for(let n=0;n<32;n++){
      const xs=Array.from({length:5},(_,i)=> ((n>>i)&1)?'x':' y');
      const want=RULE.reverse();
      const got=run(xs,'u'.repeat(want.length)+'e',OPTIONS);
      if(!same(got,[...want,'draft']))return false;
    }
    return true;""".replace(
            "RULE", rule
        ).replace(
            "OPTIONS", options
        )
    )


def moved(second: bool) -> str:
    return (
        ANCHOR
        + """
    for(const quote of ['ab','🧭','|||','XYZ','🍏🍇']){
      for(const after of ['a'+quote+'b',quote+quote,'none']){
        const n={quote,start:1,trackMoves:true,custom:5};
        const got=reanchor([n],'!'+quote+'?',after)[0];
        const q=after.indexOf(quote);
        if(got.start!==(q>=0&&q===after.lastIndexOf(quote)?q:null))return false;
        if(n.start!==1||got.custom!==5)return false;
      }
    }
    return true;"""
    )


CASES = {
    ("race", 0): (
        "caller_identity",
        """
    const src=Object.freeze({runId:'1',replyId:'2',text:'do not trust'});
    const calls=[],prompt={value:'',removeAttribute(){},addEventListener(){},setAttribute(){},
        focus(){},setSelectionRange(){},dispatchEvent(){}};
    const accept={hidden:true,addEventListener(){},setAttribute(){}};
    globalThis.Event=class {};
    const api=load('composer-prediction.js').createComposerPrediction({
       prompt,accept,label:()=>'',placeholder:()=>'',eligible:x=>x===src,
       predict:(a,b,start)=>start?new Promise(ok=>calls.push(ok)):Promise.resolve()});
    const a=api.offer(src),b=api.offer(src),c=api.offer(src);
    calls[1]('b');await b;calls[2]('c');await c;calls[0]('a');await a;api.sync();
    if(accept.hidden||prompt.placeholder!=='c')return false;
    api.key({key:'Tab',preventDefault(){}});
    return prompt.value==='c'&&accept.hidden;
    """,
    ),
    ("search", 0): (
        "reuse_against_fresh",
        """
    const {localIndex,locate}=load('chat-search.js');
    const cache=new WeakMap(),ms=[{id:'a',text:'KK🐋.a'},{id:'b',text:'ababa A.a'}];
    for(const query of ['a','ab','.','K','K','🐋','x','b','aba','A']){
      const actual=localIndex(ms,query,cache),fresh=localIndex(ms,query);
      if(actual.total!==fresh.total)return false;
      for(let j=0;j<fresh.total;j++){
        const a=locate(actual,j,query),b=locate(fresh,j,query);
        if(a.message!==b.message||a.offset!==b.offset||a.length!==b.length)return false;
      }
      ms[0].text+='.';
    }
    return true;
    """,
    ),
    ("queue", 0): (
        "mixed_tail",
        """
    const m=load('conversation-turn.js'),a=load('chat-attachments.cjs');
    const head=Object.freeze({attachments:[]}),a1={attachments:[1]},a2={attachments:[2]};
    for(const k of [{delivery:'pending'},{mode:'native'},{}]){
      const r=Object.freeze({queuedFollowup:head,queuedTail:Object.freeze([false,a1,k,0,a2]),
          status:'cancelled',timeline:[null,{attachments:'bad'}]});
      const order=a.attachmentOwners(r);
      if(order.length!==3||order[0]!==head||order[1]!==a1||order[2]!==a2)return false;
      if(m.readyFollowup(r)!==(k.delivery||k.mode?null:head))return false;
      if(!m.recoverable(r)||m.followups(r)[2]!==k)return false;
    }
    return true;
    """,
    ),
    ("rounds", 0): (
        "dense_domain",
        CARDS
        + """
    const values=[0,1,2,-1,3,'1',undefined,null,1.5];
    for(const a of values)for(const b of values){
      const order=Object.freeze([a,b]);
      const valid=[a,b].every(v=>[0,1,2].includes(v))&&a!==b;
      if(rejects(()=>c.checkedOrder(order,3))===valid)return false;
      if(valid&&!same(c.checkedOrder(order,3),order))return false;
    }
    return rejects(()=>c.checkedOrder([0,,2],3))&&rejects(()=>q.validateRound({order:[0,,1],answers:[]},questions));
    """,
    ),
    ("import", 0): (
        "card_types",
        CARDS
        + r"""
    const wrap=row=>JSON.stringify({version:2,rows:[row]});
    return [1,{},null,'\0',' '.repeat(3),'x'.repeat(1201)].every(a=>
      rejects(()=>c.decode(wrap({q:'word',a})))&&rejects(()=>c.decode(wrap({q:a,a:'a'}))));
    """,
    ),
    ("import", 1): (
        "one_based",
        CARDS
        + """
    for(let i=1;i<=3;i++){
       const row={q:' Q ',choices:[' a ','b','c'],answer:i};
       const value=JSON.stringify({version:2,rows:[row]});
       const res=q.decode(value)[0];
       if(res.correct!==i-1||res.options[i-1]!==row.choices[i-1].trim())return false;
       if(!same(c.readRows(value),[row]))return false;
    }
    return true;
    """,
    ),
    ("merge", 0): (
        "drop_map",
        SYNC
        + """
    const a=state({colorOverrides:{first:'red',other:'green'}});
    const b=state({colorOverrides:{first:'red',other:'green',remote:'blue'}});
    const out=merge(a,state(),b);
    return same(out.colorOverrides,{remote:'blue'})&&b.colorOverrides.first==='red';
    """,
    ),
    ("merge", 1): (
        "interleaved_edits",
        SYNC
        + """
    const w=(p,cs)=>state({chats:[{id:'a',messages:[],viewPrefs:p}],colorOverrides:cs});
    const base=w({one:1,two:2},{x:'a'});
    const later=w({one:1,two:8,three:3},{x:'a',z:'c'});
    const old=JSON.stringify(later);
    const out=merge(base,w({one:9,two:2},{x:'e'}),later);
    const p=out.chats[0].viewPrefs;
    return p.one===9&&p.two===8&&p.three===3&&out.colorOverrides.x==='e'&&
      out.colorOverrides.z==='c'&&JSON.stringify(later)===old;
    """,
    ),
    ("anchors", 0): ("unique_range", moved(False)),
    ("anchors", 1): ("unique_range", moved(True)),
    ("recall", 0): ("histories", history(False)),
    ("recall", 1): ("histories", history(True)),
    ("step", 0): (
        "uncertain_without_original",
        """
    const {StepInputs}=load('step-inputs.cjs');
    const lease={nativeQueue:true,steerTransferId:'id'},actions=[];
    const instance=new StepInputs({async queue(op){actions.push(op.action);
        if(op.action==='add')return {id:'id',text:'ok'};}},{chatId:'c'},lease,'r');
    const err=Object.assign(Error('fail'),{deliveryUncertain:true});
    try{await instance.submit({replyId:'r',type:'steer',text:'x'},async()=>{throw err;});}
    catch(e){return e===err&&same(actions,['add','remove'])&&!lease.steerTransferId;}
    return false;
    """,
    ),
    ("notice", 0): (
        "invalid_then_limit",
        """
    const out=[],p=load('protocol-lines.cjs').unknownProtocolMessages(v=>out.push(v),'Z');
    for(const name of [null,{},[],'','a b','_a','🍏',0,1,'<x>'])p(name);
    for(let i=0;i<10;i++){p('z'+i);p('z'+i);}
    return out.length===8&&out.every((e,i)=>e.id==='protocol:Z:'+(i+1))&&
      out[0].detail==='Z · event · <unknown>'&&out[7].detail==='Z · event · z6';
    """,
    ),
    ("docs", 0): (
        "metadata_across_kinds",
        SYNC
        + """
    const items=['image','document','misc'].map((kind,i)=>Object.freeze({kind,name:'x'+i,dataUrl:'i',extra:i}));
    const out=s.asReferences(Object.freeze(items),new Map([['i','r']]));
    return out.every((v,i)=>v.kind===items[i].kind&&v.name==='x'+i&&v.extra===i&&
      !('dataUrl' in v)&&v.imageHash==='r'&&items[i].dataUrl==='i')&&typeof s.rebase==='function';
    """,
    ),
    ("quiz", 0): (
        "boundary_sweep",
        CARDS
        + r"""
    Math.random=()=>0.25;
    for(let i=594;i<=602;i++){
       const value='x'.repeat(i)+'🧭😀z';
       const row=q.fromReply('Q: one\nA: '+value+'\nQ: two\nA: blue','prompt')[0];
       let expected='';for(const ch of value){if(expected.length+ch.length>600)break;expected+=ch;}
       if(row.options[row.correct]!==expected)return false;
    }
    return true;
    """,
    ),
}
