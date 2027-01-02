'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../renderer/context-handoff.js');
const {preserveHistory} = require('./history-snapshots.cjs');
const {handoffPath,displayConversationPath,linkDisplayHistory,sideChatContext,
  inheritExchanges,turnPrompt} = require('../renderer/conversation.js');

function make(id,harness='codex') {
  return {id,harness,title:'source',messages:[],headId:null,cwd:'work'};
}
function append(c,n,extra={}) {
  const q={id:'q'+n,parentId:c.headId,role:'user',text:'Question '+n};
  const a={id:'a'+n,parentId:q.id,role:'assistant',status:'done',text:'Answer '+n,harness:c.harness,...extra};
  c.messages.push(q,a);c.headId=a.id;
  return {q,a};
}
function branch(source,id,harness='claude') {
  const c=make(id,harness);
  let n=0;
  inheritExchanges(c,sideChatContext(source),()=>id+'-'+(++n),source);
  linkDisplayHistory(c,source,source.headId);
  return c;
}
const turns=(c,peers=[c],archives=[])=>H.completed(handoffPath(c,c.headId,peers,archives));

test('all 64 local handoff routes retain long answers without copying inputs, sessions or private steps',()=>{
  const agents=['codex','claude','qwen','gemini','stepcode','antigravity','zcode','deepseek'];
  for (const from of agents) {
    const chat=make('a',from);
    for (let i=1;i<=6;i++) append(chat,i);
    const {q}=append(chat,7,{text:'甲'.repeat(1800)+'middle'+'乙'.repeat(1800),
      timeline:[{kind:'tool',status:'done',title:'RAW',detail:'LOG'},{kind:'question',isSecret:true,title:'SECRET'}],
      changedPaths:['report.md','D:\\private.txt','../parent','.env','sub\\OBSERVER.md','only-a-link.md'],
      artifacts:[{path:'ok.docx',id:'artifact-secret'},{path:'only-a-link.md',evidence:'reference'},
        {path:'sub/observer.md',evidence:'observed'}],
      sessionId:'SESSION',reviewId:'REVIEW'});
    q.attachments=[{text:'PRIVATE FILE'}];
    for (const to of agents) {
      const c=branch(chat,'b',to);
      const plan=H.plan(turns(c,[chat,c]));
      assert.equal(plan.direct,7);
      assert.deepEqual(plan.files,['report.md','ok.docx']);
      assert.equal(plan.tools,1);
      const wire=turnPrompt('next',[],plan.exchanges);
      assert.match(wire,/middle/);
      assert.doesNotMatch(wire,/RAW|LOG|SECRET|SESSION|REVIEW|PRIVATE|private|parent|artifact-secret|\.env/);
    }
  }
});
test('window, input and draft limits cap the serialized handoff even for oversized Unicode or escaped text',()=>{
  assert.equal(H.budget(),16384);
  assert.equal(H.budget({contextWindow:1000000}),65536);
  assert.equal(H.budget({contextWindow:8000,maxInputTokens:4000}),800);
  assert.equal(H.budget({contextWindow:10000},{handoffPercent:'30'}),3000);
  assert.equal(H.budget({contextWindow:10000},{},'中'.repeat(65536)),0);
  assert.equal(H.budget({contextWindow:100000},{handoffLimit:'8192'}),8192);
  const c=make('a');
  const {q}=append(c,1,{text:'🧭"中'.repeat(5000)});
  for (const limit of [0,24,64,256,8096,65536]) {
    const result=H.plan(turns(c),{limit});
    assert.ok(result.tokens<=limit);
    if (limit>=64) {
      assert.equal(result.exchanges[0].user,q.text);
      assert.ok(result.exchanges[0].assistant.isWellFormed());
    }
  }
});
test('smart handoff keeps newest whole turns and summarizes older decisions locally',()=>{
  const c=make('a');
  append(c,1,{text:'已经决定采用 A。待办：复核'}).q.text='必须离线完成';
  for (let i=2;i<=12;i++) append(c,i,{text:'example '.repeat(160)});
  const result=H.plan(turns(c),{limit:1800});
  assert.ok(result.summarized && result.direct);
  assert.match(result.exchanges[0].assistant,/必须离线完成/);
  assert.match(result.exchanges[0].assistant,/采用 A/);
  assert.equal(result.exchanges.at(-1).user,'Question 12');
  assert.ok(result.tokens<=result.cap);
  assert.equal(H.plan(turns(c),{limit:1800,prefs:{handoffSummary:false}}).summarized,0);
});
test('quotes respect scope, mark incomplete full selections and never include raw logs by default',()=>{
  const c=make('a');
  append(c,1);append(c,2,{status:'error'});
  append(c,3,{timeline:[{kind:'tool',title:'explicit tool',detail:'token=hidden'},{kind:'tool',isSecret:true,title:'NEVER'}]});
  append(c,4,{status:'pending'});
  const input=turns(c);
  assert.equal(H.plan(input,{mode:'off'}).tokens,0);
  assert.equal(H.plan(input,{mode:'recent',recent:1}).exchanges[0].user,'Question 3');
  assert.equal(H.plan(input,{mode:'summary'}).summarized,2);
  assert.ok(H.plan(input,{mode:'full',limit:5}).incomplete);
  assert.equal(H.plan(input,{mode:'full'}).direct,2);
  assert.equal(H.plan(input,{mode:'selected'}).direct,0);
  assert.doesNotMatch(JSON.stringify(H.plan(input,{prefs:{handoffTools:false}}).exchanges),/tool|hidden/i);
  const out=H.plan(input,{mode:'selected',selected:new Set(['a3']),logs:new Set(['a3'])});
  assert.match(JSON.stringify(out.exchanges),/explicit tool/);
  assert.doesNotMatch(JSON.stringify(out.exchanges),/NEVER|hidden|Question 1/);
});
test('privacy and workspace boundaries apply to original, branch, quoted and unavailable history',()=>{
  const source=make('a');
  append(source,1);append(source,2,{privacyContextReset:true});append(source,3);
  const c=branch(source,'b');
  assert.deepEqual(turns(c,[source,c]).map(t=>t.q.text),['Question 2','Question 3']);
  assert.equal(turns(c,[c,{...source,sealed:true}]).length,0);
  assert.equal(turns(c,[c,{...source,cwd:'elsewhere'}]).length,0);
  assert.equal(turns({...source,contextStart:4}).length,1);
  assert.equal(turns({...source,sealed:true}).length,0);
  assert.equal(turns({...source,temporary:true}).length,0);
  append(c,4,{privacyContextReset:true});
  assert.deepEqual(turns(c,[source,c]).map(t=>t.q.text),['Question 4']);
});
test('disabling memory covers linked history and the detached version until a clean restart',()=>{
  const source=make('a');
  append(source,1).q.attachments=[{projectContext:{key:'personal'},text:'secret memory'}];
  append(source,2);
  const c=branch(source,'b');
  const next={chats:[c]};
  preserveHistory({chats:[source,c]},next);
  globalThis.CognixPrivacy={settings:{memoryEnabled:false}};
  try {
    assert.equal(turns(c,[source,c]).length,0);
    assert.equal(turns(c,[c],next.historySnapshots).length,0);
    append(c,3,{privacyContextReset:true});
    assert.equal(turns(c,[c],next.historySnapshots).length,1);
  } finally {delete globalThis.CognixPrivacy;}
});

test('deleting ancestors stores a shared text version, drops secrets and reclaims unreferenced rows',()=>{
  const source=make('a');
  for (let n=1;n<=6;n++) append(source,n,{sessionId:'secret',reviewId:'secret',timeline:[{kind:'tool',title:'secret'}]}).q.attachments=[{text:'secret'}];
  const c=branch(source,'b'),d=branch(source,'d');
  append(c,7);
  const e=branch(c,'e');
  append(source,8);
  const state={chats:[source,c,d,e]},next={chats:[d,e]};
  preserveHistory(state,next);
  assert.equal(next.historySnapshots.length,2);
  assert.equal(next.historySnapshots.find(c=>c.id==='a').messages.length,12);
  assert.doesNotMatch(JSON.stringify(next.historySnapshots),/secret|Question 8/);
  assert.equal(turns(e,next.chats,next.historySnapshots).length,7);
  assert.equal(displayConversationPath(e,next.chats,e.headId,next.historySnapshots).length,14);
  const fewer={chats:[d]};
  preserveHistory(next,fewer);
  assert.equal(fewer.historySnapshots.length,1);
  const cleared={chats:[]};
  preserveHistory(fewer,cleared);
  assert.equal(cleared.historySnapshots,undefined);
  d.displaySource.snapshot=false;
  preserveHistory(state,fewer);
  assert.equal(fewer.historySnapshots,undefined);
});
test('moved workspaces retain only later turns after repeated saves and source deletion',()=>{
  const c=make('m');
  append(c,1);c.contextStart=2;append(c,2);
  const b=branch(c,'b');
  const next={chats:[b]};
  preserveHistory({chats:[c,b]},next);
  const reloaded={chats:[b]};
  preserveHistory(next,reloaded);
  assert.doesNotMatch(JSON.stringify(reloaded),/Question 1/);
  assert.equal(turns(b,[b],reloaded.historySnapshots).length,1);
});
