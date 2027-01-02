'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const vm = require('node:vm');
const {ConversationFile} = require('./storage.cjs');
const {SharedConversations} = require('./shared-conversations.cjs');
const {checkThreadStart,projectThreadRun} = require('./project-threads.cjs');
const {diff} = require('../renderer/conversation-sync.js');
const graph = require('../renderer/project-thread-state.js');
const {estimate,budget}=require('../renderer/context-handoff.js');

const chat = id => ({id,title:id,projectId:'project',cwd:'/work',harness:'qwen',providerId:'api',
  providerRevision:'v1',model:'qwen4-max',messages:[],headId:null,draft:''});
const target = id => ({chatId:id,replyId:'reply-'+id,runId:'run-'+id,create:true,headId:null});
const link = ({chatId,replyId}) => ({chatId,replyId});
const get = (s,id) => s.chats.find(c => c.id === id);
const last = (s,id) => get(s,id).messages.at(-1);

async function setup(t,ids=['one']) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-threads-'));
  t.after(() => fs.rm(dir,{force:true,recursive:true,maxRetries:4}));
  const file = new ConversationFile(path.join(dir,'chats.json'));
  await file.write({version:2,selected:'parent',chats:[chat('parent'),chat('other')],modelDefaults:{}});
  const shared = new SharedConversations(file);
  const plan = {chatId:'parent',runId:'run',headId:null,threadGroup:{replyId:'answer',targets:ids.map(target),
    ...(ids.length>1 && {placement:'serial'})}};
  const before = await shared.read();
  const commit = async (fn,source=1) => {
    const base = await shared.read(), copy=structuredClone(base);
    fn(copy);
    return shared.commit(diff(base,copy),{source});
  };
  function stage(s,p=plan) {
    const {targets,replyId} = p.threadGroup;
    function turn(c,id,runId,question,reply) {
      c.messages.push({id:'q-'+id,role:'user',text:'你是谁？',parentId:c.headId,...question},
        {id,parentId:'q-'+id,role:'assistant',status:'pending',pendingRunId:runId,text:'',harness:c.harness,
          providerId:c.providerId,providerRevision:c.providerRevision,model:c.model,runApprovalMode:'ask',...reply});
      c.headId=id;
    }
    turn(get(s,p.chatId),replyId,p.runId,{}, {threadLinks:targets.map(link),
      ...(p.threadGroup.placement && {threadBatch:{placement:p.threadGroup.placement}})});
    for (const item of targets) {
      if (item.create) s.chats.push(chat(item.chatId));
      turn(get(s,item.chatId),item.replyId,item.runId,{threadSource:{chatId:p.chatId,replyId}});
    }
  }
  const start = async (p=plan) => {
    await shared.reserve(p,1);
    await commit(s=>stage(s,p));
  };
  const stop = new AbortController(),events=[];
  const watch = (options={}) => projectThreadRun({shared,lease:shared.leases.get('parent'),sourceId:'parent',
    projectName:'P',allowed:()=>true,emit:event=>events.push(event),signal:stop.signal,english:true,...options});
  async function finish(id,text,status='done') {
    await commit(s=>{
      const m=last(s,id);
      Object.assign(m,{status,text});delete m.pendingRunId;
    });
    shared.release(id==='parent' ? plan.runId : 'run-'+id,1);
  }
  return {file,shared,plan,before,commit,stage,start,events,stop,watch,finish};
}

test('a group has one owner across windows and all of its links are durable before dispatch',async t=>{
  const {file,shared,plan,start}=await setup(t,['one','two','three','four']);
  await start();
  await assert.rejects(shared.reserve(plan,2));
  const state=await file.read(), source=get(state,'parent');
  assert.equal(shared.leases.size,5);
  assert.equal(state.selected,'parent');
  assert.deepEqual(graph.describe(state.chats,source,last(state,'parent')).map(r=>r.status),Array(4).fill('running'));
  for (const item of plan.threadGroup.targets) {
    assert.equal(shared.owned(item.runId,1,item.chatId),true);
    assert.equal(shared.owned(item.runId,2,item.chatId),false);
    assert.equal(shared.leases.get(item.chatId).committed,true);
    assert.equal(graph.origin(state.chats,get(state,item.chatId)).chat,source);
    await assert.rejects(shared.reserve({chatId:item.chatId,runId:'race',headId:item.replyId},2));
  }
});

test('self, stale, duplicate, reused, invalid, deleted and over-limit destinations leave no partial reservations',async t=>{
  const {shared,plan}=await setup(t,['one','two']);
  shared.deleted.add('removed');
  for (const patch of [{chatId:'one'},{chatId:'parent'},{chatId:'removed'},{chatId:'other'},{replyId:'answer'},
    {runId:'run'},{runId:'run-one'},{runId:'invalid run'},{headId:'stale'},{create:false}]) {
    const p=structuredClone(plan);
    Object.assign(p.threadGroup.targets[1],patch);
    await assert.rejects(shared.reserve(p,1),JSON.stringify(patch));
    assert.equal(shared.leases.size,0);
  }
  for (const targets of [[],[1,2,3,4,5].map(i=>target('c'+i))]) {
    await assert.rejects(shared.reserve({...plan,threadGroup:{targets,replyId:'answer'}},1));
  }
  for (const data of [{queueId:'queue'},{replay:true},{headId:'stale'}])
    await assert.rejects(shared.reserve({...plan,...data},1));
  await shared.reserve({chatId:'other',runId:'run-two'},2);
  await assert.rejects(shared.reserve(plan,1));
  assert.deepEqual([...shared.leases.keys()],['other']);
});

test('partial, one-way or mismatched group writes cannot create orphan chats',async t=>{
  const {file,shared,before,stage,plan,commit}=await setup(t);
  await shared.reserve(plan,1);
  for (const corrupt of [
    s=>s.chats.pop(),s=>{s.chats[0]=structuredClone(before.chats[0]);},
    s=>{last(s,'one').pendingRunId='other';},s=>{last(s,'parent').threadLinks=[];},
    s=>{get(s,'one').messages[0].threadSource.chatId='other';},
    s=>{get(s,'one').messages[0].attachments=[{name:'private'}];},
    s=>{get(s,'one').messages[0].text='/compact';},
    s=>{get(s,'one').projectId='another';},s=>{get(s,'one').cwd='/elsewhere';},
    s=>{get(s,'parent').archived=true;},s=>{get(s,'one').archived=true;},
    s=>{last(s,'one').inherited=true;},s=>{last(s,'parent').inherited=true;},
    s=>{last(s,'one').providerId='unexpected';},s=>{last(s,'parent').providerRevision='v2';},
  ]) {
    await assert.rejects(commit(s=>{stage(s);corrupt(s);}),String(corrupt));
    assert.deepEqual(await file.read(),before);
    assert.ok(!shared.leases.get('parent').committed);
  }
});

test('a peer can save a draft but cannot redirect or finish a live project thread',async t=>{
  const {shared,before,start,commit,watch,finish}=await setup(t);
  await start();
  const stale=structuredClone(before);
  Object.assign(get(stale,'parent'),{providerId:'other-provider',providerRevision:'v2'});
  await assert.rejects(shared.commit(diff(before,stale),{source:2}),/关联对话/);
  for (const id of ['parent','one']) {
    for (const fields of [{projectId:'another'},{cwd:'/other'},{harness:'stepcode'},{model:'other-model'},
      {archived:true},{contextStart:1},{reasoningEffort:'high'}])
      await assert.rejects(commit(s=>Object.assign(get(s,id),fields),2),/关联对话/);
    await assert.rejects(commit(s=>Object.assign(last(s,id),{status:'done',text:'forged'}),2),/关联对话/);
    await commit(s=>{get(s,id).draft='my edits';},2);
  }
  const pending=watch().collect();
  await finish('one','actual result');
  const report=await pending;
  assert.match(report,/actual result/);
  assert.doesNotMatch(report,/forged|my edits/);
  assert.equal(get(await shared.read(),'parent').providerId,'api');
  assert.equal(get(await shared.read(),'one').draft,'my edits');
});

test('failed commit readback and lost acknowledgement cannot strand pending threads or release a peer',async t=>{
  const {shared,plan,commit,stage,file}=await setup(t,['one','two']);
  await commit(s=>{get(s,'parent').draft='original';});
  await shared.reserve({chatId:'other',runId:'unrelated',headId:null},1);
  await shared.reserve(plan,1);
  const read=file.read.bind(file);
  let failures=2;
  file.read=async()=>{if (failures-->0) throw Error('read failure');return read();};
  await assert.rejects(commit(s=>{stage(s);get(s,'parent').draft='';}),/read failure/);
  await assert.rejects(shared.read(),/read failure/);
  assert.equal(await shared.finishRun('run',2),false);
  const members=['run-two','run','run-one'];
  await Promise.all(members.map(id=>shared.finishRun(id,1)));
  assert.deepEqual([...shared.leases.keys()],['other']);
  const saved=await read();
  for (const id of ['parent','one','two']) {
    assert.equal(last(saved,id).status,'cancelled');
    assert.equal(last(saved,id).threadInterrupted,true);
    assert.equal(last(saved,id).pendingRunId,undefined);
  }
  assert.equal(get(saved,'parent').draft,'original');
  assert.deepEqual(saved,await shared.read());
});

test('abandoning a failed start leaves an already dispatched independent thread running',async t=>{
  const {shared,start,finish}=await setup(t);
  await start();
  shared.leases.get('one').started=true;
  await shared.finishRun('run',1);
  const s=await shared.read();
  assert.equal(last(s,'parent').status,'cancelled');
  assert.equal(last(s,'one').status,'pending');
  await finish('one','completed separately');
  assert.equal(last(await shared.read(),'one').text,'completed separately');
});

test('the main process checks the committed route, question and permissions again before starting',async t=>{
  const {shared,start}=await setup(t);
  await start();
  const c=get(await shared.read(),'one'),lease=shared.leases.get('one');
  const request={runId:lease.runId,chatId:c.id,projectId:c.projectId,cwd:c.cwd,prompt:'你是谁？',
    harness:c.harness,providerId:c.providerId,providerRevision:c.providerRevision,model:c.model,approvalMode:'ask'};
  for (const patch of [{runId:'not-authorized'},{chatId:'other'},{harness:'zcode'},{projectId:'unrelated'},
    {cwd:'/unrelated'},{sessionId:'old-session'},{providerId:'wrong'},{providerRevision:'retired'},
    {model:'different-model'},{approvalMode:'qwen-yolo'},{images:[{}]},{compact:true},{forkFrom:{}},
    {browserTool:{}},{prompt:'another instruction'}])
    assert.throws(()=>checkThreadStart(c,lease,{...request,...patch},c.headId),undefined,JSON.stringify(patch));
  assert.throws(()=>checkThreadStart(c,{...lease,committed:false},request,c.headId));
  assert.throws(()=>checkThreadStart(c,lease,request,'other-reply'));
  checkThreadStart(c,lease,request,c.headId);
  for (const approvalMode of ['qwen-yolo','auto','auto-edit','codex-custom','qwen-full-access']) {
    c.messages.at(-1).runApprovalMode=approvalMode;
    assert.throws(()=>checkThreadStart(c,lease,{...request,approvalMode},c.headId));
  }
});

test('a window can remove a finished target while a provider is loading without leaking its old answer',async t=>{
  const {start,watch,finish,commit}=await setup(t,['one','two']);
  await start();
  await finish('one','do not forward');
  await finish('two','remaining answer');
  const remove=id=>commit(s=>{s.chats=s.chats.filter(c=>c.id!==id);},2);
  const report=await watch().collect({modelInfo:async()=>{await remove('one');}});
  assert.doesNotMatch(report,/do not forward/);
  assert.match(report,/remaining answer/);
  assert.match(report,/"status":"missing"/);
  await assert.rejects(watch().collect({modelInfo:async()=>{await remove('two');}}),/No linked thread/);
});

test('project dispatch rechecks its lease and visibility before launching and closes abandoned runs',async t=>{
  // Exercise the actual IPC handler with inert host services. Running just the
  // coordinator would miss an await between reading the answer and launching.
  const main=await fs.readFile(path.join(__dirname,'main.cjs'),'utf8');
  const handler=main.slice(main.indexOf("withWindow('run:start'"),main.indexOf("withWindow('run:control'"));
  for (const phase of ['release-source','release-target','release-late','review','authorization','protected','revoked','disabled','cancelled','partial']) {
    const {shared,start,commit,finish,plan}=await setup(t,phase==='partial'?['one','two']:['one']);
    await commit(s=>{
      const c=get(s,'parent');
      c.messages.push({id:'prior',role:'assistant',status:'done',parentId:null,text:'Prior',sessionId:'session'});
      c.headId=plan.headId='prior';
    });
    await start();
    if (!phase.startsWith('release-')) await finish('one','removed answer');
    if (phase==='partial') await finish('two','visible answer');
    const remove=()=>commit(s=>{s.chats=s.chats.filter(c=>c.id!=='one');},2);
    const calls=[],events=[],runs=new Map(),none=()=>{},privacy={prefs:{historyEnabled:true,internalThreads:true}};
    let dispatch,removing,reviewPrompt,watching=false,reviewsFinished=0;
    async function authorize() {
      if (phase==='release-late') removing=shared.finishRun('run-one',1);
      if (phase==='partial') await remove();
      if (phase==='revoked') privacy.prefs.historyEnabled=false;
      if (phase==='disabled') privacy.prefs.internalThreads=false;
      if (phase==='cancelled') void runs.get('run').stop();
      if (phase==='protected') await shared.enqueue(()=>{
        const chats=shared.current.chats.map(c=>c.id==='one' ? require('./chat-vault.cjs').lockedChat(c.id) : c);
        shared.current={...shared.current,chats};
      });
      // Enqueued by the other window, still awaiting its durable write.
      if (phase==='authorization') removing=shared.commit({edits:[{id:'one',remove:true}]},{source:2});
    }
    vm.runInNewContext(handler,{
      shared,projectThreadRun,checkThreadStart,AbortController,runs,threadPlan:require('./project-thread-plan.cjs'),
      externalIntent:require('./agent-boundary.cjs').externalIntent,threadIntent:require('../renderer/project-thread-intent.js'),
      withWindow:(_,fn)=>{dispatch=fn;},validateRun:require('./bridge.cjs').validateRun,extensions:{checkStart:none},profileKey:none,
      scheduleHost:{validateRequest:none,authorize},
      forwardRunEvent:(_,channel,event)=>events.push(event),
      windows:{record:()=>true,isReading:()=>true,retireHidden:none},
      projects:{list:()=>({projects:[{id:'project',name:'P'}]}),runDirectory:async()=>'/work'},
      system:{english:()=>true},privacy,connectionFor:async()=>({}),
      workspace:'',workspaceKey:none,bridge:()=>({env:{}}),nativeProfileFor:none,maintenance:{note:none},
      TurnOutputs:class {observed=new Map();watch(){watching=true;}stopWatching(){watching=false;}},
      reviews:{begin:async(_,req)=>{reviewPrompt=req.prompt;if (phase==='review') await remove();},finish:async()=>{reviewsFinished++;}},
      artifacts:{finish:async output=>{output.stopWatching();}},turnResult:event=>event,
      launchTurn:(_,request,cwd,receive)=>{
        calls.push(request);receive({type:'done'});return {closed:Promise.resolve()};
      },
    });
    const request={chatId:'parent',runId:'run',projectId:'project',cwd:'/work',harness:'qwen',model:'qwen4-max',
      providerId:'api',providerRevision:'v1',approvalMode:'ask',prompt:'My request',sessionId:'session'};
    const owner={id:1,win:{webContents:{isDestroyed:()=>false}}};
    if (phase.startsWith('release-')) {
      if (phase!=='release-source') {
        Object.assign(request,{chatId:'one',runId:'run-one',prompt:'你是谁？'});
        delete request.sessionId;
      }
      // Admit run:start while a previously queued release is still writing.
      const late=phase==='release-late';
      if (!late) removing=shared.finishRun(request.runId,owner.id);
      await assert.rejects(dispatch(owner,request),/生成权限/,phase);
      await removing;
      if (!late) assert.equal(last(shared.current,request.chatId).status,'cancelled');
      assert.equal(shared.leases.has(request.chatId),false);
      assert.equal(calls.length,0);
      assert.equal(reviewsFinished,late?1:0);
      assert.equal(watching,false);
      assert.equal(runs.size,0);
      continue;
    }
    await dispatch(owner,request);
    await removing;
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(runs.size,0);
    assert.equal(shared.observers.size,0);
    assert.equal(watching,false);
    assert.equal(reviewsFinished,1);
    assert.equal(reviewPrompt,'My request');
    assert.equal(calls.length,phase==='partial'?1:0,phase);
    if (phase==='partial') {
      assert.match(calls[0].prompt,/^My request[\s\S]*"status":"missing"[\s\S]*visible answer/);
      assert.doesNotMatch(calls[0].prompt,/removed answer/);
      assert.equal(calls[0].approvalMode,'ask');
    } else {
      assert.equal(events.at(-1).type,phase==='cancelled'?'cancelled':'error');
      assert.equal(events.at(-1).sessionResumable,true);
      assert.equal(events.at(-1).sessionId,'session');
    }
  }
});

test('two readers of a shared directory do not both claim the same output in the parent receipts',async t=>{
  const {start,watch,finish,commit}=await setup(t,['one','two']);
  await start();
  const {collect,tools}=watch();
  const result=collect();
  await commit(s=>{
    last(s,'one').artifacts=[{id:'write',path:'shared.md',evidence:'reported'}];
    last(s,'two').artifacts=[{id:'link',path:'shared.md',evidence:'reference'},
      {id:'other',path:'private.md',evidence:'observed'}];
  });
  await finish('one','');
  await finish('two','核对完成');
  const report=await result;
  assert.match(report,/"artifactCount":1/);
  assert.match(report,/"artifactCount":0,"relatedFileCount":2/);
  assert.doesNotMatch(report,/shared\.md|private\.md/);
  const b=await tools.call('cognix_read_thread',{chatId:'two'});
  assert.equal(b.threads[0].artifactCount,0);
  assert.equal(b.threads[0].relatedFileCount,2);
});

test('a wait observes the exact delegated answer even after a later reply or a queued turn',async t=>{
  const {shared,start,watch,events,finish,commit}=await setup(t,['one','two']);
  await start();
  const {collect,tools}=watch();
  const report=collect();
  assert.equal(events.length,1);
  assert.equal((await tools.call('cognix_wait_threads',{timeoutMs:0})).status,'timeout');
  await finish('one','original answer');
  await commit(s=>{
    const c=get(s,'one');
    c.messages.push({id:'private-q',role:'user',text:'not delegated',parentId:c.headId},
      {id:'private-a',role:'assistant',status:'done',parentId:'private-q',text:'unrelated reply'});
    c.headId='private-a';c.draft='private draft';
  },2);
  assert.equal(shared.observers.size,1);
  assert.equal(events.length,2);
  await finish('two','partial private text','error');
  const text=await report;
  assert.match(text,/original answer/);
  assert.match(text,/"status":"error"/);
  assert.doesNotMatch(text,/unrelated reply|not delegated|partial private|private draft/);
  assert.equal(shared.observers.size,0);
  const read=await tools.call('cognix_read_thread',{chatId:'one'});
  assert.equal(read.threads[0].text,'original answer');
  assert.equal(read.threads[0].replyId,'reply-one');
});

test('only the user-approved prompt and destination are receipted, without a second execution',async t=>{
  const {shared,start,watch,finish}=await setup(t);
  await start();
  const {tools}=watch();
  const granted=await tools.call('cognix_create_thread',{prompt:'你是谁？'},'1');
  assert.deepEqual(await tools.call('cognix_create_thread',{prompt:'你是谁？'},'2'),granted);
  assert.equal(granted.threads.length,1);
  assert.equal(shared.leases.size,2);
  for (const [op,arg] of [['cognix_create_thread',{prompt:'你是谁？',cwd:'/'}],
    ['cognix_create_thread',{prompt:'other'}],['cognix_read_thread',{chatId:'other'}],
    ['cognix_read_thread',{chatId:'parent'}],['cognix_wait_threads',{timeoutMs:-1}],
    ['cognix_wait_threads',{timeoutMs:120001}],['cognix_wait_threads',{timeoutMs:0,includeAll:true}],
    ['cognix_send_to_thread',{chatId:'one',prompt:'你是谁？'}],['different',{}]])
    assert.ok((await tools.call(op,arg)).error);
  await finish('one','a'.repeat(15999)+'🥑secret tail');
  const item=(await tools.call('cognix_read_thread',{chatId:'one'})).threads[0];
  assert.ok(item.truncated);
  assert.equal(item.text,'a'.repeat(15999));
  shared.release('run',1);
  assert.ok((await tools.call('cognix_read_thread',{chatId:'one'})).error);
});

test('a linked follow-up requires the same project, the exact head and a round-trip origin',async t=>{
  const {shared,start,watch,finish}=await setup(t);
  await start();
  await finish('one','answer');
  await finish('parent','summary');
  const next={chatId:'parent',runId:'second',headId:'answer',threadGroup:{replyId:'summary',
    targets:[{chatId:'one',runId:'again',headId:'reply-one',create:false,replyId:'new-answer'}]}};
  for (const patch of [{chatId:'other',headId:null},{headId:'stale'},{chatId:'parent',headId:'answer'}]) {
    const p=structuredClone(next);
    Object.assign(p.threadGroup.targets[0],patch);
    await assert.rejects(shared.reserve(p,2));
  }
  await shared.reserve({chatId:'one',runId:'peer',headId:'reply-one'},2);
  await assert.rejects(shared.reserve(next,1));
  shared.release('peer',2);
  await start(next);
  const {tools}=watch();
  assert.ok((await tools.call('cognix_create_thread',{prompt:'你是谁？'})).error);
  const result=await tools.call('cognix_send_to_thread',{chatId:'one',prompt:'你是谁？'});
  assert.equal(result.threads[0].replyId,'new-answer');
  const snapshot=await shared.read();
  assert.equal(snapshot.chats.length,3);
  assert.equal(graph.origin(snapshot.chats,get(snapshot,'one')).replyId,'answer');
});

test('approval and question requests wake a tool without completing or answering for the user',async t=>{
  const {shared,start,events,watch,commit,finish}=await setup(t);
  await start();
  const {collect,tools}=watch();
  const report=collect();
  for (const kind of ['question','approval']) {
    const check=tools.call('cognix_wait_threads',{timeoutMs:1000});
    await commit(s=>{last(s,'one').timeline=[{kind,status:'waiting',detail:'private tool output'}];});
    const result=await check;
    assert.equal(result.threads[0].status,kind);
    assert.equal(shared.observers.size,1);
    assert.match(events.at(-1).text,/needs your/);
    await commit(s=>{last(s,'one').timeline[0].status='done';});
  }
  await finish('one','answer');
  assert.doesNotMatch(await report,/private tool output/);
  assert.equal(shared.observers.size,0);
});

test('stopping a wait detaches the listener and leaves the target independent',async t=>{
  const {shared,start,watch,stop,finish}=await setup(t);
  await start();
  const {collect,tools}=watch();
  const waiting=collect();
  stop.abort();
  await assert.rejects(waiting);
  assert.equal(shared.observers.size,0);
  assert.equal(shared.wasCancelled('run-one'),false);
  await finish('one','still independent');
  assert.ok((await tools.call('cognix_read_thread',{chatId:'one'})).error);
  assert.equal(last(await shared.read(),'one').text,'still independent');
});

test('a long wait reports the delay, stays attached once and redacts credentials in the final result',async t=>{
  const {shared,start,watch,finish,events}=await setup(t);
  await start();
  const {collect,tools}=watch({waitNoticeMs:0});
  const pending=collect();
  assert.equal((await tools.call('cognix_wait_threads',{timeoutMs:5})).status,'timeout');
  assert.equal(events.at(-1).threadWaitTimedOut,true);
  assert.equal(shared.observers.size,1);
  await finish('one','answer token=private-value');
  assert.doesNotMatch(await pending,/private-value/);
  assert.equal(events.at(-1).threadWaitTimedOut,false);
  assert.equal(shared.observers.size,0);
  const item=await tools.call('cognix_read_thread',{chatId:'one'});
  assert.equal(item.threads[0].text,'answer token=[redacted]');
});

test('only the exact requested prompt is accepted, even when its credential is masked on every return path',async t=>{
  const {shared,plan,commit,stage,finish,watch}=await setup(t);
  const prompt='Check token=private-test-marker';
  await shared.reserve(plan,1);
  await commit(s=>{stage(s);get(s,'one').messages[0].text=prompt;});
  await finish('one','answer');
  const {tools,collect}=watch();
  assert.doesNotMatch(await collect(),/private-test-marker/);
  for (const [method,args] of [['cognix_create_thread',{prompt}],['cognix_wait_threads',{}],['cognix_read_thread',{chatId:'one'}]]) {
    const receipt=await tools.call(method,args);
    assert.equal(receipt.threads[0].prompt,'Check token=[redacted]');
  }
  assert.ok((await tools.call('cognix_create_thread',{prompt:'Check token=[redacted]'})).error);
});

test('a failed, empty, unknown or interrupted result is never reported as a successful answer',async t=>{
  for (const [status,body] of [['error','partial'],['cancelled','partial'],['done','  '],['unknown','partial']]) {
    const {start,watch,finish}=await setup(t);
    await start();
    await finish('one',body,status);
    await assert.rejects(watch().collect(),/No linked thread/);
  }
});

test('the parent shares its configured budget across replies and never splits a Unicode pair',async t=>{
  const {start,finish,watch,shared}=await setup(t,['one','two','three','four']);
  await start();
  const long='🌱'.repeat(15000);
  await finish('one',long);
  await finish('two','用中文回答'.repeat(5000));
  await finish('three','summary');
  await finish('four','private failure','error');
  const model={contextWindow:16000},prefs={handoffPercent:'10'},prompt='summarize';
  const report=await watch().collect({modelInfo:()=>model,prefs,prompt});
  const index=report.lastIndexOf('\n')+1, json=report.slice(index),rows=JSON.parse(json);
  assert.ok(estimate(json)<=budget(model,prefs,prompt+report.slice(0,index)));
  assert.deepEqual(rows.map(row=>row.status),['done','done','done','error']);
  assert.equal(rows[0].prompt,'你是谁？');
  assert.equal(rows[1].sameQuestionAs,rows[0].replyId);
  assert.ok(rows[0].text.length>8 && rows[0].text.isWellFormed() && rows[0].truncated);
  assert.ok(rows[1].text.length>8 && rows[1].truncated);
  assert.equal(rows[2].text,'summary');
  assert.equal(rows[3].text,undefined);
  assert.equal(last(await shared.read(),'one').text,long);
  await assert.rejects(watch().collect({modelInfo:()=>({contextWindow:128}),prompt}),/budget/);
});

test('closing a window or restarting interrupts only its pending turns and does not resend',async t=>{
  for (const cold of [true,false]) {
    const {shared,file,start,finish}=await setup(t,['one','two']);
    await start();
    await finish('one','kept');
    if (!cold) await shared.interrupt(1);
    const recovered=new SharedConversations(file);
    const s=await recovered.read();
    assert.equal(recovered.leases.size,0);
    assert.equal(s.chats.length,4);
    const parent=last(s,'parent');
    assert.equal(parent.status,'cancelled');
    assert.equal(parent.threadInterrupted,true);
    assert.deepEqual(graph.describe(s.chats,get(s,'parent'),parent).map(r=>r.status),['done','interrupted']);
    assert.deepEqual(await new SharedConversations(file).read(),s);
  }
});

test('renames keep links, moving or protecting either chat hides all target text',async t=>{
  const {shared,start,finish,watch}=await setup(t);
  await start();
  await finish('one','secret');
  const {tools}=watch({allowed:()=>false});
  assert.ok((await tools.call('cognix_read_thread',{chatId:'one'})).error);
  const source=await shared.read();
  for (const id of ['one','parent']) {
    for (const patch of [{projectId:'other'},{cwd:'/other'},{sealed:true},{temporary:true},{sideChat:{}},{historyOnly:true}]) {
      const state=structuredClone(source);
      Object.assign(get(state,id),patch);
      assert.equal(graph.origin(state.chats,get(state,'one')),null);
      const rows=graph.describe(state.chats,get(state,'parent'),last(state,'parent'));
      assert.ok(!rows.length || !rows[0].question && !rows[0].reply);
    }
  }
  const state=structuredClone(source);
  get(state,'one').title='renamed';
  assert.equal(graph.origin(state.chats,get(state,'one')).replyId,'answer');
});
