'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {task,groups,estimate}=require('../renderer/project-thread-usage.js');
const turns=require('../renderer/conversation-turn.js');

function batch() {
  const source={id:'s',projectId:'project',messages:[]};
  const chats=[source];
  const answer=(id,usage,start=10,end=90)=>({id,role:'assistant',status:'done',text:'ok',harness:'codex',model:'M',providerId:'P',
    usage:{turn:usage,session:{total:9999},contextUsed:2000},threadRunId:'run-'+id,threadLaunchedAt:start,startedAt:5,finishedAt:end});
  function dispatch(id,links,threadBatch={}) {
    const q={role:'user',text:'question',id:id+'-q',parentId:source.headId ?? null};
    const r={...answer(id,{total:500,input:300,output:200},90,140),parentId:q.id,threadLinks:links,threadBatch};
    source.headId=id;
    source.messages.push(q,r);
    return r;
  }
  function target(id,owner,usage) {
    const question={id:id+'-q',role:'user',text:'prompt',parentId:null,threadSource:{chatId:'s',replyId:owner}};
    const reply={...answer(id,usage),parentId:question.id};
    const chat={projectId:source.projectId,id:'chat-'+id,messages:[question,reply],headId:id};
    chats.push(chat);
    return {link:{chatId:chat.id,replyId:reply.id},reply,question,chat};
  }
  const a=target('a','first',{total:300,input:200,output:100,cacheRead:100,cacheWrite:10});
  const b=target('b','first');
  const first=dispatch('first',[a.link,b.link]);
  return {chats,source,first,a,b,target,dispatch};
}
test('task counts only the reported per-turn totals and merges overlapping intervals',()=>{
  const {chats,source,first,a}=batch();
  a.chat.messages.push({...a.reply,id:'other',threadRunId:'later',parentId:a.reply.id});
  const report=task(chats,source,first);
  assert.equal(report.sums.total,800);
  assert.equal(report.partial,true);
  assert.equal(report.missing,1);
  assert.equal(report.reported,2);
  assert.equal(report.coverage.cacheRead,1);
  assert.equal(report.elapsed,130);
  const restored=structuredClone(chats);
  assert.deepEqual(task(restored,restored[0],restored[0].messages.at(-1)),report);
});
test('a retry, a re-summary of the first batch and a separate branch stay distinct',()=>{
  const {chats,source,first,dispatch,target,a,b}=batch();
  b.reply.status='error';
  const c=target('c','retry',{total:20});
  const reused={...a.link,fromReplyId:first.id};
  const retry=dispatch('retry',[reused,c.link],{retryOf:first.id});
  const other=dispatch('other',[target('d','other',{total:999}).link]);
  const again=dispatch('again',[reused,{...b.link,fromReplyId:first.id}],{summaryOf:first.id});
  const result=task(chats,source,again);
  assert.equal(result.reported,5);
  assert.equal(result.missing,1);
  assert.equal(result.sums.total,1820);
  assert.equal(task(chats,source,retry).sums.total,1320);
  assert.equal(task(chats,source,other).sums.total,1499);
  assert.equal(task(chats,source,first).sums.total,800);
  source.headId=first.id;
  assert.equal(task(chats,source,again),undefined);
  assert.equal(task(chats,source,{...first,inherited:true}),undefined);
});
test('unstarted cancellations, pending work, private or unavailable targets are not zero-token runs',()=>{
  const {chats,source,first,a,b}=batch();
  delete first.threadLaunchedAt;
  first.status='cancelled';
  delete first.usage;
  b.reply.status='pending';
  const check=()=>task(chats,source,first,c=>c!==a.chat);
  const result=check();
  assert.equal(result.pending,1);
  assert.equal(result.skipped,1);
  assert.equal(result.unavailable,1);
  assert.equal(result.sums.total,undefined);
  assert.equal(result.missing,0);
  assert.equal(result.runs.some(r=>r.id===a.reply.threadRunId),false);
  b.chat.projectId='moved';
  assert.equal(check().unavailable,2);
  a.question.inherited=true;
  assert.equal(task(chats,source,first).sums.total,undefined);
});
test('invalid and partial totals, duplicate run IDs and numeric overflow never inflate totals',()=>{
  const {chats,source,first,a,b}=batch();
  b.reply.usage.turn={input:5,output:3,total:2};
  const result=task(chats,source,first);
  assert.equal(result.sums.input,505);
  assert.equal(result.sums.total,800);
  assert.equal(result.missing,1);
  b.reply.threadRunId=a.reply.threadRunId;
  assert.equal(task(chats,source,first).runs.length,2);
  a.reply.usage.turn.total=Number.MAX_SAFE_INTEGER;
  const overflow=task(chats,source,first);
  assert.equal(overflow.sums.total,undefined);
  assert.equal(overflow.overflow,true);
});
test('estimation requires explicit rates, never reprices a subscription or assumes missing cache data',()=>{
  const {chats,source,first}=batch();
  first.providerId='chatgpt:account';
  const report=task(chats,source,first);
  const [group]=groups(report);
  assert.equal(report.accounts,1);
  assert.equal(group.rows.length,1);
  const rates={input:'2',output:'3'};
  assert.equal(estimate(group,rates),0.0007);
  assert.equal(estimate(group,{...rates,separate:true,cacheRead:'1',cacheWrite:'4'}),0.00062);
  for (const input of ['','Infinity','-1','0x40','1e99','0.3.2'])
    assert.equal(estimate(group,{...rates,input}),undefined);
  assert.equal(estimate(group,{...rates,separate:true}),undefined);
  first.providerId='P';first.providerRevision='2';
  assert.equal(groups(task(chats,source,first)).length,2);
});
test('launch time survives cancellation separately from a queued, unstarted reservation',()=>{
  const reply={role:'assistant',status:'pending',threadRunId:'run',pendingRunId:'run',startedAt:3,timeline:[]};
  const chat={messages:[reply]},current={id:'run',reply};
  const event={runId:'run',type:'capabilities',threadLaunchedAt:20};
  assert.equal(turns.apply(chat,current,event,21).saveNow,true);
  turns.apply(chat,current,{...event,threadLaunchedAt:30},30);
  turns.apply(chat,current,{type:'cancelled',runId:'run'},35);
  assert.equal(reply.threadLaunchedAt,20);
  assert.equal(reply.pendingRunId,undefined);
  assert.equal(reply.threadRunId,'run');
});
