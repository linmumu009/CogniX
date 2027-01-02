'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {parse,plan}=require('../renderer/project-thread-intent.js');
const graph=require('../renderer/project-thread-state.js');
const {planBatch,batchInfo,verifyBatch,verifyReused,cancelBatch,waitForPredecessors,replyInputs}=require('./project-thread-batches.cjs');
const {evidence}=require('./project-thread-advisor.cjs');

test('named and ordered assignments resolve before confirmation, in both languages',()=>{
  for (const text of [
    '用 Codex 和 Claude Code 新建两个线程，分别让前者写提纲、后者核对数据',
    '新建两个线程，分别让 Codex 写提纲、Claude Code 核对数据',
    '新建两个线程，用 Codex 写提纲，用 Claude Code 核对数据',
    '新建两个线程，分别用 Codex 和 Claude Code，后者核对数据，前者写提纲',
    '请新建两个独立的线程，第一个让 Codex 写提纲，第二个让 Claude Code 核对数据',
    '开两条对话，第二条由 Claude Code 核对数据，第一条用 Codex 写提纲',
    '用 Codex 和 Claude Code 新建两个线程，前者写提纲，Claude Code 核对数据',
    '新建两个线程，一个让 Codex 写提纲，另一个让 Claude Code 核对数据',
    'Create two threads with Codex and Claude Code, ask the first to 写提纲 and the second to 核对数据',
  ]) {
    const intent=parse(text);
    assert.equal(intent.confirm,true,text);
    assert.equal(intent.split,true,text);
    assert.deepEqual(intent.include,['codex','claude'],text);
    assert.deepEqual(intent.tasks,[{prompt:'写提纲'},{prompt:'核对数据'}],text);
    assert.equal(intent.prompt,'');
  }
  const tasks=parse('新建四个线程，第一条写提纲\n第二条校对\n第三条“核对，第四个季度的费用”\n第四条做预算');
  assert.deepEqual(tasks.tasks.map(t=>t.prompt),['写提纲','校对','核对，第四个季度的费用','做预算']);
  assert.equal(tasks.confirm,true);
});

test('plain two-way briefs stay ordered and do not capture concurrency questions or quoted agent names',()=>{
  for (const text of ['新建两个线程，一个负责写提纲，一个负责核对数据',
    '新建两个线程，一个写提纲，另一个核对数据',
    'Create two threads, one to 写提纲 and the other to 核对数据']) {
    const result=parse(text);
    assert.ok(result.confirm && result.split && !result.include,text);
    assert.deepEqual(result.tasks,[{prompt:'写提纲'},{prompt:'核对数据'}]);
  }
  const explicit=parse('新建两个线程，分别让 Gemini CLI 写提纲，Qwen Code 核数');
  assert.deepEqual(explicit.include,['gemini','qwen']);
  assert.deepEqual(explicit.tasks,[{prompt:'写提纲'},{prompt:'核数'}]);
  const quoted=parse('新建两个线程，第一条“让 Codex 写提纲”，第二条“Claude Code 是谁”');
  assert.ok(!quoted.include);
  assert.deepEqual(quoted.tasks,[{prompt:'让 Codex 写提纲'},{prompt:'Claude Code 是谁'}]);
  assert.equal(parse('新建两个线程，一个负责从消息队列读取，一个负责发到套接字'),null);
  assert.equal(parse('Create two threads, one producer and the other consumer using a mutex'),null);
  assert.equal(parse('新建两个线程，每个CLI都不同，问他们你是谁，不用 Antigravity').prompt,'你是谁');
  assert.equal(parse('新建两个线程，每个CLI都不同，问他们，“你是谁”').prompt,'你是谁');
});

test('ambiguous briefs never dispatch or silently broadcast; quoted questions are not assignments',()=>{
  for (const text of ['新建两个线程，分别写提纲和核对数据','用 Codex 和 Claude Code 新建两个线程，前者写提纲、前者核数',
    '新建两个线程，第一条让 Cursor 写提纲，第二条让 Codex 校对',
    '新建两个线程，第一条让 Claude Code 写提纲，第二条核数',
    '用 Codex 和千问新建两个线程，第一个让千问写提纲，第二个让 Codex 写摘要',
    '新建两个线程，第一个让 Codex 写提纲，第二个让千问校对，不要用千问',
    '新建三个线程，前者写提纲，后者核对数据','新建两个线程，分别让 Codex 写提纲、Codex 校对',
    '新建两个线程，Codex 写提纲，Claude Code 核数。不要用Claude Code']) {
    const intent=parse(text);
    assert.ok(intent.confirm && intent.unresolvedTasks && !intent.tasks && !intent.prompt,text);
  }
  assert.equal(parse('新建两个线程，前者写提纲，后者核对数据，等我确认后再发送'),null);
  assert.equal(parse('请解释“新建两个线程，前者写提纲，后者核对数据”'),null);
  assert.equal(parse('新建两个线程，问“不要用 Claude Code，Codex 是谁”').prompt,'不要用 Claude Code，Codex 是谁');
  assert.equal(parse('新建两个线程，问你是谁，不要改文件').prompt,'你是谁，不要改文件');
});

test('punctuation, line breaks and exclusion aliases cannot admit an excluded or unmanaged agent',()=>{
  const roster=['antigravity','codex','qwen','claude'].map(id=>({id}));
  for (const last of ['。不要antigravity',' 不用 Antigravity','，除了 Antigravity 以外','\n不使用 agy','，不要使用 antigravity']) {
    const intent=parse('在这个项目下新建3个线程，每个的cli都不一样，分别问问你是谁'+last);
    assert.deepEqual(intent.exclude,['antigravity'],last);
    assert.equal(intent.prompt,'你是谁',last);
    assert.deepEqual(plan(intent,roster),{ids:['codex','qwen','claude'],valid:true,available:3});
    assert.equal(plan(intent,[...roster.slice(0,3),{id:'gemini',disabled:true}]).valid,false);
  }
  const missing=parse('用 Codex 和 Cursor 新建两个线程，分别让前者写提纲、后者核数');
  assert.equal(plan(missing,roster).valid,false);
  assert.equal(missing.prompt,'');
});

function fixture(statuses=['done','error']) {
  const chats=[];
  const chat=id=>({id,projectId:'project',cwd:'work',messages:[],headId:null});
  const add=(c,id,extra)=>{
    const question={id:'q-'+id,parentId:c.headId,role:'user',text:'question-'+id};
    const reply={id,parentId:question.id,role:'assistant',text:'reply-'+id,harness:'qwen',status:'done',...extra};
    if (reply.status==='pending') reply.pendingRunId='run-'+id;
    c.messages.push(question,reply);
    c.headId=id;
    return {question,reply};
  };
  const source=chat('parent');
  chats.push(source);
  const {reply}=add(source,'report',{threadLinks:[]});
  const children=statuses.map((status,i)=>{
    const c=chat('target-'+i);
    chats.push(c);
    const {question,reply:result}=add(c,'answer-'+i,{status});
    question.threadSource={chatId:source.id,replyId:reply.id};
    reply.threadLinks.push({chatId:c.id,replyId:result.id});
    return c;
  });
  const rows=()=>graph.describe(chats,source,reply);
  return {chats,source,children,reply,rows,add};
}

test('a draft requires explicit approval and a reciprocal completed answer, never sends or selects another turn',async()=>{
  const {source,reply,chats,children,add}=fixture(['done','error']);
  const {projectThreadRun}=require('./project-threads.cjs');
  const lease={runId:'run',threadGroup:{replyId:reply.id,targets:reply.threadLinks}};
  const events=[], shared={current:{chats},leases:new Map([[source.id,lease]])};
  const start=()=>projectThreadRun({shared,sourceId:source.id,lease,allowed:()=>true,
    signal:new AbortController().signal,emit:e=>events.push(e)});
  reply.status='pending';
  reply.pendingRunId='run';
  const name='cognix_draft_followup', args={chatId:children[0].id,prompt:'请核对年份'};
  assert.ok((await start().tools.call(name,args)).error);
  lease.plan={meta:{advice:true}};
  const allowed=start();
  for (const patch of [{chatId:children[1].id},{chatId:'foreign'},{prompt:' /team go'},{prompt:'token=secretvalue'},
    {prompt:'\0'},{prompt:'\r\n'},{prompt:'a'.repeat(2001)},{send:true}])
    assert.ok((await allowed.tools.call(name,{...args,...patch})).error);
  assert.equal(events.length,0);
  const draft=await allowed.tools.call(name,args);
  assert.equal(draft.status,'drafted');
  assert.deepEqual(await allowed.tools.call(name,args),draft);
  assert.ok((await allowed.tools.call(name,{...args,prompt:'另一条'})).error);
  assert.ok((await allowed.tools.call('cognix_send_to_thread',args)).error);
  assert.equal(events.length,1);
  assert.equal(children[0].messages.length,2);
  shared.leases.clear();
  assert.ok((await allowed.tools.call(name,args)).error);
  reply.status='done';
  const get=()=>graph.suggestion(chats,source,reply.id);
  reply.text='正文\n建议追问 #1：请核对年份';
  assert.equal(get(),undefined);
  reply.threadBatch={approved:lease.plan.meta};
  const expected={...args,replyId:children[0].headId};
  assert.deepEqual(get(),expected);
  for (const text of ['建议追问 #1：/team go','建议追问 #2：请核对','> 建议追问 #1：请核对','建议追问 #1：请核对\n参考']) {
    reply.text=text;
    assert.equal(get(),undefined);
  }
  reply.threadSuggestion=events[0].threadSuggestion;
  assert.deepEqual(get(),expected);
  reply.threadSuggestion.replyId='other';
  assert.equal(get(),undefined);
  reply.threadSuggestion=expected;
  children[0].archived=true;
  assert.equal(get(),undefined);
  delete children[0].archived;
  add(children[0],'later',{});
  assert.equal(get(),undefined);
});

test('only explicitly selected, unchanged excerpts from this approved batch can reach a planner or follow-up',()=>{
  const {source,reply,chats,children,add}=fixture(['done','done']);
  const ctx={shared:{current:{chats},leases:new Map()}};
  reply.threadBatch={approved:{slots:[1,3]}};
  const t=(_,en)=>en;
  const target=children[0];
  target.harness='qwen';
  target.messages[1].text='A'.repeat(3999)+'🚀tail';
  children[1].messages[1].text='token=topsecret';
  const [first,second]=graph.excerpts(chats,source,reply.id);
  assert.equal(first.text,'A'.repeat(3999));
  assert.ok(first.truncated);
  assert.equal(second.text,'token=[redacted]');
  const review={replyId:reply.id,selected:[second]};
  const read=(overrides,options=[target])=>evidence(ctx,source,{...review,...overrides},options,t);
  const plain=read();
  assert.deepEqual(plain.excerpts,[{agent:'qwen',slot:3,text:'token=[redacted]',truncated:false}]);
  for (const selected of [[],[first,first],[{...second,text:'forged'}],[{...second,slot:1}],[{...second,chatId:target.id}]])
    assert.throws(()=>read({selected}));
  const follow={chatId:target.id,headId:target.headId};
  assert.ok(read({follow}).followup);
  assert.throws(()=>read({follow},[{...target,harness:'codex'}]));
  ctx.shared.leases.set(target.id,{});
  assert.throws(()=>read({follow}));
  ctx.shared.leases.clear();
  add(target,'newer');
  assert.throws(()=>read({follow}));
  assert.deepEqual(read(),plain);
  children[1].messages[1].text='changed';
  assert.throws(()=>read());
  children[1].messages[1].text='token=topsecret';
  delete reply.threadBatch;
  assert.throws(()=>read());
});

test('reply inputs require exact run, agent, recipient and source and exclude files and unapproved data',()=>{
  const {source,reply,children,chats}=fixture(['done','done','pending']);
  const result=children[0].messages[1];
  Object.assign(result,{threadRunId:'actual',text:'ok token=secret '+'x'.repeat(9000),artifacts:[{path:'private'}]});
  children[1].messages[1].text='unapproved';
  const slot={...reply.threadLinks[0],slot:1,harness:'qwen',runId:'actual'};
  const lease={threadSource:{chatId:source.id,replyId:reply.id},targetReplyId:'answer-2',runId:'run-answer-2',
    committed:true,inputs:[slot]};
  const read=()=>replyInputs({chats},lease,{},{},"hello",true);
  const text=read();
  assert.doesNotMatch(text,/secret|unapproved|private/);
  assert.match(text,/token=\[redacted\]/);
  const [item]=JSON.parse(text.split('\n').at(-1));
  assert.ok(item.truncated && item.text.length<=8000);
  for (const key of ['threadRunId','harness','text','status']) {
    const previous=result[key];
    result[key]=key==='text'?' ':'different';
    assert.throws(read);
    result[key]=previous;
  }
  children[0].archived=true;
  assert.throws(read);
  children[0].archived=false;
  lease.runId='old';
  assert.throws(read);
  lease.runId='run-answer-2';
  children[0].messages[0].threadSource.replyId='swapped';
  assert.throws(read);
});

test('a retry renumbers new dependencies and requires explicit inputs for old successes, including after skipped slots',()=>{
  const {chats,source,children,reply}=fixture(['done','error','error']);
  reply.threadBatch={approved:{slots:[1,3,4]}};
  children[2].messages[0].threadTask={after:[1,3]};
  const plan=graph.recovery(chats,source,reply.id,'retry');
  const input=graph.retryInputs(plan,plan.replace[1]);
  assert.deepEqual(input,{after:[1],previous:[{slot:1,chatId:children[0].id,replyId:'answer-0'}]});
});

test('receipt totals distinguish approval, clarification, empty, file-only and interrupted results',()=>{
  const statuses=[
    {status:'done',text:'ok'}, {status:'done',text:' ',artifacts:[{id:'artifact'}]}, {status:'done',text:''},
    {status:'pending',timeline:[{kind:'question',status:'waiting'}]}, {status:'pending',timeline:[{status:'waiting'}]},
    {status:'pending'}, {status:'error'}, {status:'cancelled',threadInterrupted:true}, {status:'cancelled'},
    undefined,{status:'unexpected'},
  ].map(graph.statusOf);
  assert.deepEqual(statuses,['done','done','error','question','approval','running','error','interrupted','cancelled','missing','unknown']);
  assert.deepEqual(graph.counts(statuses.map(status=>({status}))),{done:2,attention:2,running:1,failed:3,cancelled:1,missing:2});
  const task={prompt:'Outline',role:'Writer',deliverable:'one page',material:'private reference',files:['secret.txt']};
  assert.match(graph.taskText(task,true),/private reference/);
  assert.match(graph.taskText(task,false),/secret.txt/);
  assert.equal(graph.taskText(task,true,{summary:true}),'Outline\n\nRole\nWriter\n\nDeliverable and acceptance criteria\none page');
});

test('recovery holds original reciprocal answers, not follow-ups; explicit cancellation is not failure',()=>{
  const {source,chats,children,reply,add}=fixture(['done','error','cancelled']);
  add(children[0],'newer');
  const plan=graph.recovery(chats,source,reply.id,'retry');
  assert.deepEqual(plan.replace.map(r=>r.replyId),['answer-1']);
  assert.equal(plan.rows[0].reply.text,'reply-answer-0');
  const target={chatId:'retry-child',replyId:'retry-answer',harness:'qwen',create:true};
  const group={targets:[target],operation:'retry',previous:'report',placement:'copy'};
  assert.throws(()=>planBatch(chats,source,{...group,targets:[{...target,harness:'claude'}]}));
  const lease={...planBatch(chats,source,group),threadGroup:group,headId:source.headId};
  assert.deepEqual(lease.reportTargets,[{...reply.threadLinks[0],fromReplyId:'report'},target,
    {...reply.threadLinks[2],fromReplyId:'report'}]);
  const next=add(source,'retry',{threadBatch:batchInfo(group),threadLinks:lease.reportTargets}).reply;
  assert.equal(graph.recovery(chats,source,'report','retry'),undefined);
  assert.doesNotThrow(()=>verifyBatch(chats,source,next,lease));
  const reused=graph.describe(chats,source,next);
  assert.doesNotThrow(()=>verifyReused(reused,lease));
  reused[0].reply.text='changed';
  assert.throws(()=>verifyReused(reused,lease));
  assert.throws(()=>verifyBatch(chats,source,next,lease));
  next.threadLinks[0].fromReplyId='retry';
  assert.equal(graph.describe(chats,source,next)[0].status,'missing');
});

test('a retry must stage fresh input for the exact failed slot, including after importing a backup',()=>{
  for (const prior of [{needsFiles:true},{files:['budget.xlsx']}]) {
    const {source,chats,reply,add}=fixture(['done','error']);
    const [success,failed]=graph.describe(chats,source,reply);
    failed.question.threadTask={prompt:failed.question.text,...prior};
    const target={chatId:'retry-child',replyId:'retry-answer',harness:failed.reply.harness,create:true};
    const group={targets:[target],operation:'retry',previous:reply.id,placement:'copy'};
    assert.throws(()=>planBatch(chats,source,{...group,placement:'serial'}));
    const lease={...planBatch(chats,source,group),threadGroup:group,headId:source.headId};
    const next=add(source,'retry',{threadBatch:batchInfo(group),threadLinks:lease.reportTargets}).reply;
    lease.preparedFiles=new Map([[success.chatId,['other.xlsx']],[target.chatId,[]]]);
    assert.throws(()=>verifyBatch(chats,source,next,lease));
    lease.preparedFiles.set(target.chatId,['chosen-again.xlsx']);
    assert.doesNotThrow(()=>verifyBatch(chats,source,next,lease));
    delete failed.question.threadTask;
    assert.throws(()=>verifyBatch(chats,source,next,lease));
  }
});

test('a report-only turn cannot re-run tasks, create pointer chains or retry an invalid path',()=>{
  const {chats,source,reply,add,children}=fixture();
  const group={operation:'summary',previous:reply.id,targets:[]};
  const {reportTargets}=planBatch(chats,source,group);
  assert.ok(reportTargets.every(t=>t.fromReplyId===reply.id));
  const next=add(source,'summary',{threadBatch:batchInfo(group),threadLinks:reportTargets}).reply;
  assert.equal(graph.recovery(chats,source,next.id,'retry'),undefined);
  const fresh=planBatch(chats,source,{...group,previous:next.id});
  assert.deepEqual(fresh.reportTargets,reportTargets);
  assert.throws(()=>planBatch(chats,source,{...group,placement:'serial'}));
  assert.throws(()=>planBatch(chats,source,{...group,targets:[{create:true}]}));
  children[0].messages[0].threadSource.replyId=next.id;
  assert.throws(()=>planBatch(chats,source,group));
  children[0].messages[0].threadSource.replyId=reply.id;
  children[0].sealed=true;
  assert.throws(()=>planBatch(chats,source,group));
  children[0].sealed=false;
  source.headId=null;
  assert.throws(()=>planBatch(chats,source,group));
  source.headId=next.id;
  children[0].messages[1].status='pending';
  assert.throws(()=>planBatch(chats,source,group));
  children[0].messages[1].status='error';
  assert.throws(()=>planBatch(chats,source,group));
});

test('native read-only continuity and folder ownership survive a manual turn and do not follow a stale binding',()=>{
  const {chats,source,children,add}=fixture(['done']);
  const child=children[0];
  source.messages[1].threadBatch={placement:'read-only'};
  add(child,'manual',{runApprovalMode:'ask'});
  assert.equal(graph.readOnlyThread(child,chats),true);
  child.messages[0].threadReadOnly=true;
  assert.equal(graph.readOnlyThread(child),true);
  assert.equal(graph.readOnlyThread(source),false);
  assert.equal(graph.canFollow(chats,source,child),true);
  child.threadWorkspace={mode:'copy',unavailable:true};
  assert.equal(graph.canFollow(chats,source,child),false);
  const group={targets:[{create:true}]};
  assert.throws(()=>planBatch(chats,source,{targets:[{create:true},{create:true}]}));
  source.threadWorkspace={mode:'copy',id:'unique'};
  for (const placement of [undefined,'serial','read-only','anything']) assert.throws(()=>planBatch(chats,source,{...group,placement}));
  for (const placement of ['git','copy']) assert.deepEqual(planBatch(chats,source,{...group,placement}),{});
});

test('serial dispatch waits for durable predecessors and unsubscribes on finish, lost edge or abort',async ()=>{
  for (const action of ['finish','lost','cancel','abort','aborted']) {
    const {chats,source,reply,children}=fixture(['pending','pending','pending']);
    const controller=new AbortController();
    if (action==='aborted') controller.abort();
    const observers=new Set();
    const shared={current:{chats},observe(cb){observers.add(cb);return ()=>observers.delete(cb);}};
    const notify=()=>{for(const cb of observers) cb(shared.current);};
    const lease={threadSource:{chatId:source.id,replyId:reply.id},after:reply.threadLinks.slice(0,2)};
    const promise=waitForPredecessors(shared,lease,controller.signal);
    if(action!=='aborted') {
      children[0].messages[1].status='error';
      notify();
      assert.equal(observers.size,1);
      if(action==='finish') children[1].messages[1].status='done';
      if(action==='lost') children[1].messages[0].threadSource=null;
      if(action==='cancel') lease.cancelled=true;
      if(action==='abort') controller.abort();
      notify();
    }
    if(action==='finish') await promise; else await assert.rejects(promise);
    assert.equal(observers.size,0);
  }
});

test('group cancellation marks all original leases first, ignoring unrelated, mismatched and stale runs',async()=>{
  const {chats,reply,source,rows}=fixture(['pending','pending','pending','pending']);
  reply.pendingRunId='parent-run';
  reply.status='pending';
  const leases=new Map(),runs=new Map(),cancelled=[],stopped=[];
  const shared={read:async()=>({chats}),leases,requestCancel:id=>cancelled.push(id)};
  const request={chatId:source.id,replyId:reply.id,runId:'forged-unrelated'};
  leases.set(source.id,{committed:true,runId:reply.pendingRunId,threadGroup:{replyId:reply.id}});
  for (const [i,row] of rows().entries()) {
    const runId=row.reply.pendingRunId;
    const current={committed:true,runId,threadSource:row.question.threadSource,targetReplyId:row.replyId};
    leases.set(row.chatId,current);
    runs.set(runId,{chatId:row.chatId,checkTarget(id){if(id!==row.replyId || i===2) throw Error('expired');},
      async stop(){stopped.push(runId);assert.equal(cancelled.length,3);if(i===1) throw Error('stop failed');}});
    if (i===3) current.runId='different-turn';
  }
  const result=await cancelBatch({shared,runs},request);
  assert.deepEqual(result,{requested:3,failed:1});
  assert.deepEqual(cancelled,['parent-run','run-answer-0','run-answer-1']);
  assert.deepEqual(stopped,['run-answer-0','run-answer-1']);
  assert.ok(rows().every(graph.active));
  await assert.rejects(cancelBatch({shared,runs},{chatId:source.id,replyId:'unknown'}));
});
