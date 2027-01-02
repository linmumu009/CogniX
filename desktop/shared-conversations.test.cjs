'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const {ConversationFile} = require('./storage.cjs');
const {SharedConversations} = require('./shared-conversations.cjs');
const {StepInputs} = require('./step-inputs.cjs');
const {diff,acknowledgedDraftImages,asReferences,rebase,recoverDraft} = require('../renderer/conversation-sync.js');

const image = {kind:'image',name:'draft.png',mime:'image/png',format:'png',
  dataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGMwdArGihiGlgQAT2UxgXpwLboAAAAASUVORK5CYII='};
const chat = id => ({id,title:id,messages:[],headId:null,draft:''});
async function setup(t, chats) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-shared-'));
  t.after(() => fs.rm(dir,{force:true,recursive:true,maxRetries:4}));
  const file = new ConversationFile(path.join(dir,'conversations.json'));
  const data = {version:2,selected:chats[0].id,chats,historySort:'recent',modelDefaults:{}};
  await file.write(data);
  return {file, shared:new SharedConversations(file),data};
}
const change = (base,edit) => {
  const copy = structuredClone(base); edit(copy);
  return diff(base,copy);
};

async function runningQueue(t,harness='codex',native=false) {
  const {file,shared}=await setup(t,[{...chat('a'),harness,providerId:'same'}]);
  const scope={chatId:'a',replyId:'first'};
  await shared.reserve({chatId:'a',runId:'run'},1);
  const lease=shared.leases.get('a');
  Object.assign(lease,{desktopQueue:true,canSteer:native||harness==='codex',nativeQueue:native});
  await shared.commit(change(await shared.read(),s=>{
    const c=s.chats[0];c.headId='first';
    c.messages.push({id:'first',role:'assistant',status:'pending',pendingRunId:'run'});
  }),{source:1});
  const add=async (text,withImage=false)=>{
    const state=await shared.commit(change(await shared.read(),s=>{
      const c=s.chats[0];c.draft=text;
      if (withImage) c.draftFiles=[image];
    }),{source:1});
    return shared.queue({...scope,action:'add',text,draft:{text,files:state.chats[0].draftFiles || []}});
  };
  const current=async()=> (await shared.read()).chats[0].messages.at(-1);
  const target=input=>({...scope,queueId:input.id,expectedText:input.text});
  return {shared,file,scope,lease,add,current,target};
}

test('all eight desktop adapters transfer ordered queued siblings on a durable transport, not on reservation',async t=>{
  for(const harness of ['codex','claude','qwen','deepseek','gemini','antigravity','zcode','stepcode']) {
    const {shared,add,current,target}=await runningQueue(t,harness);
    const one=await add('first'),two=await add('second'),three=await add('third');
    await shared.queue({...target(two),action:'move',direction:-1});
    await shared.queue({...target(two),action:'edit',text:'edited'});
    await assert.rejects(shared.queue({...target(two),action:'remove'}),/已变化/);
    await shared.queue({...target(three),action:'remove'});
    assert.equal((await current()).queuedFollowup.text,'edited');
    const completed=await shared.commit(change(await shared.read(),s=>{
      const m=s.chats[0].messages[0];m.status='done';delete m.pendingRunId;delete m.queuedTail;
    }),{source:1});
    shared.release('run',1,two.id);
    const reservation={chatId:'a',runId:'next',headId:'first',queueId:two.id};
    await assert.rejects(shared.reserve({...reservation,queueText:'second'},1),/连接已变化/);
    await shared.reserve({...reservation,queueText:'edited'},1);
    await assert.rejects(shared.queue({...target(one),action:'move',direction:-1}));
    const started=await shared.commit(change(completed,s=>{
      const c=s.chats[0];c.headId='answer';
      c.messages.push({id:'q',parentId:'first',role:'user',text:'edited',queuedFrom:two.id},
        {id:'answer',parentId:'q',role:'assistant',pendingRunId:'next',status:'pending'});
    }),{source:1});
    assert.equal(started.chats[0].messages[0].queuedTail[0].id,one.id);
    shared.leases.get('a').desktopQueue=true;
    const next=await shared.commit(change(started,s=>{s.chats[0].messages[2].desktopQueue=true}),{source:1});
    assert.equal(next.chats[0].messages[0].queuedTail,undefined);
    assert.equal(next.chats[0].messages[0].queuedFollowup,undefined);
    assert.equal((await current()).queuedFollowup.id,one.id);
    assert.equal((await current()).queuedTail,undefined);
  }
});

test('20 queued prompts survive restart with duplicate text and the overflowing draft remains editable',async t=>{
  const {file,add}=await runningQueue(t);
  const ids=[];
  for (let i=0;i<20;i++) ids.push((await add('repeat')).id);
  await assert.rejects(add('overflow'),/20/);
  const chat=(await new SharedConversations(file).read()).chats[0];
  const reply=chat.messages[0];
  assert.equal(chat.draft,'overflow');
  assert.equal(new Set(ids).size,20);
  assert.deepEqual([reply.queuedFollowup,...reply.queuedTail].map(q=>q.id),ids);
});

test('guidance consumes only the selected text on ACK, rejects stale edits and preserves unconfirmed delivery',async t=>{
  const {shared,file,add,current,target}=await runningQueue(t);
  const first=await add('first'),second=await add('second'),third=await add('third',true);
  await assert.rejects(shared.steerQueued(target(third),assert.fail),/附件/);
  await assert.rejects(shared.steerQueued(target(second),async()=>{throw new Error('rejected')}),/rejected/);
  assert.equal((await current()).queuedTail[0].delivery,undefined);
  await shared.steerQueued(target(second),async(id,action)=>{
    assert.equal(id,'run');assert.equal(action.text,'second');
    await assert.rejects(shared.queue({...target(second),action:'remove'}),/正在发送/);
    const recovered=(await new SharedConversations(file).read()).chats[0].messages[0];
    assert.equal(recovered.queuedTail[0].delivery,'uncertain');
  });
  assert.equal((await current()).queuedTail[0].id,third.id);
  await assert.rejects(shared.steerQueued(target(first),async()=>{
    throw Object.assign(new Error('timeout'),{deliveryUncertain:true});
  }),/timeout/);
  assert.equal((await current()).queuedFollowup.delivery,'uncertain');
  await shared.interrupt(1);
  const cold=new SharedConversations(file);
  await assert.rejects(cold.reserve({chatId:'a',headId:'first',runId:'new',queueId:first.id},2));
  await cold.queue({...target(first),action:'restore'});
  const c=(await cold.read()).chats[0];
  assert.equal(c.draft,'first');
  assert.equal((await file.loadImage(c.messages[0].queuedFollowup.attachments[0])).dataUrl,image.dataUrl);
  await cold.commit(change(await cold.read(),s=>{s.chats[0].providerId='different'}),{source:2});
  await assert.rejects(cold.reserve({chatId:'a',headId:'first',runId:'new',queueId:third.id},2));
});

test('Step native delivery transfers a local tail, and a refused conversion restores the item in place',async t=>{
  const {shared,lease,add,current,target}=await runningQueue(t,'stepcode',true);
  const step=new StepInputs(shared,{chatId:'a'},lease,'first');
  let first;
  await step.submit({type:'follow_up',replyId:'first',text:'native'},async op=>{first=op});
  const two=await add('second'),three=await add('third');
  await assert.rejects(shared.queue({...target(two),action:'move',direction:-1}));
  await assert.rejects(shared.steerQueued(target(three),(_,action)=>step.submit(action,async()=>{throw new Error('refused')})),/refused/);
  assert.deepEqual((await current()).queuedTail.map(q=>q.text),['second','third']);
  const event=step.event({type:'nativeDelivery',inputId:first.inputId,mode:'follow_up'});
  await shared.commit(change(await shared.read(),s=>{
    const c=s.chats[0];c.headId=event.replyId;c.messages[0].status='done';delete c.messages[0].pendingRunId;
    c.messages.push({id:event.questionId,parentId:'first',role:'user',queuedFrom:event.inputId},
      {id:event.replyId,parentId:event.questionId,role:'assistant',status:'pending',pendingRunId:'run'});
  }),{source:1});
  assert.equal((await current()).queuedFollowup.id,two.id);
  assert.equal((await current()).queuedTail[0].id,three.id);
});

test('native guidance locks one draft for the active turn and keeps later typing and queued messages independent',async t=>{
  for (const harness of ['claude','qwen','zcode','deepseek','antigravity']) {
    const {shared,lease,add,current,scope,target}=await runningQueue(t,harness);
    const first=await add('next');
    const draft={...scope,runId:'run',action:'steerDraft',draft:'  focus  '};
    const type=text=>shared.read().then(base=>shared.commit(change(base,s=>{s.chats[0].draft=text}),{source:1}));
    await type(draft.draft);
    await assert.rejects(shared.steerQueued(draft,assert.fail),/能力/);
    lease.canSteer=true;
    await assert.rejects(shared.steerQueued({...draft,runId:'old'},assert.fail),/草稿/);
    await assert.rejects(shared.steerQueued({...draft,draft:'stale'},assert.fail),/草稿/);
    await shared.steerQueued(draft,async(id,action)=>{
      assert.equal(id,'run');
      assert.deepEqual(action,{type:'steer',text:'focus',replyId:'first'});
      const row=(await current()).queuedTail[0];
      assert.equal(row.delivery,'sending');
      assert.equal((await shared.read()).chats[0].draft,'');
      await assert.rejects(shared.queue({...target(row),action:'remove'}));
      await assert.rejects(shared.steerQueued(target(first),assert.fail));
      await add('later');
      await type('new draft');
    });
    assert.equal((await current()).queuedFollowup.id,first.id);
    assert.deepEqual((await current()).queuedTail.map(q=>q.text),['later']);
    assert.equal((await shared.read()).chats[0].draft,'new draft');
    await assert.rejects(shared.steerQueued(target(first),async()=>{throw new Error('lost worker')}),/lost worker/);
    assert.equal((await current()).queuedFollowup.delivery,'uncertain');
    await assert.rejects(shared.queue({...target(first),action:'requeue'}));
  }
});

test('an uncollected guide never becomes a follow-up without an explicit decision, even after restart',async t=>{
  const {shared,file,lease,add,current,target}=await runningQueue(t,'qwen');
  lease.canSteer=true;
  const first=await add('ordinary'),second=await add('guide');
  const missed=()=>shared.steerQueued(target(second),async()=>{
    throw Object.assign(new Error('not collected'),{deliveryNotSent:true});
  });
  await assert.rejects(missed(),/not collected/);
  assert.equal((await current()).queuedTail[0].delivery,'notSent');
  await assert.rejects(shared.queue({...target(second),action:'requeue',expectedText:'old'}));
  await shared.queue({...target(second),action:'requeue'});
  assert.equal((await current()).queuedTail[0].delivery,undefined);
  await assert.rejects(missed(),/not collected/);
  const cold=new SharedConversations(file);
  const next={chatId:'a',runId:'new',headId:'first',queueId:first.id};
  await assert.rejects(cold.reserve(next,1),/已变化/);
  await cold.queue({...target(second),action:'restore'});
  assert.equal((await cold.read()).chats[0].draft,'guide');
  await cold.reserve(next,1);
});

test('a pending Step conversion reserves room for rollback while another window queues',async t=>{
  const {shared,lease,add,current,target}=await runningQueue(t,'stepcode',true);
  const step=new StepInputs(shared,{chatId:'a'},lease,'first');
  await step.submit({type:'follow_up',replyId:'first',text:'native'},async()=>{});
  const second=await add('second');
  for (let i=2;i<20;i++) await add('later');
  await assert.rejects(shared.steerQueued(target(second),(_,action)=>step.submit(action,async()=>{
    await assert.rejects(add('another window'),/20/);
    throw new Error('refused');
  })),/refused/);
  assert.equal((await current()).queuedTail.length,19);
  assert.equal((await current()).queuedTail[0].id,second.id);
  assert.equal(lease.steerTransferId,undefined);
});

test('an unanswered Step guidance command pauses the queue even after the native head is removed',async t=>{
  const {shared,file,lease,add,current,target}=await runningQueue(t,'stepcode',true);
  const step=new StepInputs(shared,{chatId:'a'},lease,'first');
  await step.submit({type:'follow_up',replyId:'first',text:'native'},async()=>{});
  const head=(await current()).queuedFollowup;
  const second=await add('next'),third=await add('check receipt');
  await assert.rejects(shared.steerQueued(target(third),(_,action)=>step.submit(action,async()=>{
    throw Object.assign(new Error('connection closed'),{deliveryUncertain:true});
  })),/connection closed/);
  const cold=new SharedConversations(file);
  await cold.queue({...target(head),action:'remove'});
  const next={chatId:'a',runId:'next',headId:'first',queueId:second.id};
  const reply=(await cold.read()).chats[0].messages[0];
  assert.equal(reply.queuedTail[0].delivery,'uncertain');
  await assert.rejects(cold.reserve(next,2),/已变化/);
  await cold.queue({...target(third),action:'restore'});
  assert.equal((await cold.read()).chats[0].draft,third.text);
  assert.equal(await cold.reserve(next,2),true);
});

test('Step receipts bind delivery to one answer and preserve undelivered images across restart', async t => {
  const {shared,file} = await setup(t,[{...chat('step'),harness:'stepcode'}]);
  await shared.reserve({runId:'run',chatId:'step',headId:null},1);
  await shared.commit(change(await shared.read(),s => {
    const c=s.chats[0]; c.headId='first';
    c.messages.push({id:'first',parentId:null,role:'assistant',status:'pending',pendingRunId:'run',timeline:[]});
  }),{source:1});
  const inputs=new StepInputs(shared,{chatId:'step'},shared.leases.get('step'),'first');
  inputs.event({type:'capabilities',nativeQueue:true,controlImages:true});
  const command={type:'follow_up',replyId:'first',text:'follow',images:[image]};
  await assert.rejects(inputs.submit({...command,text:'/rejected'},async op => {
    inputs.event({type:'nativeDropped',mode:op.type,inputId:op.inputId});
    throw new Error('upstream refused');
  }),/upstream refused/);
  assert.equal((await shared.read()).chats[0].messages[0].queuedFollowup,undefined);
  let sent;
  await inputs.submit(command,async action => {sent=action;});
  const original=(await shared.read()).chats[0].messages[0];
  assert.equal(sent.images[0].imageHash,original.queuedFollowup.attachments[0].imageHash);
  assert.equal((await file.loadImage(sent.images[0])).dataUrl,image.dataUrl);
  assert.equal(inputs.event({type:'nativeQueued',inputId:sent.inputId,mode:'follow_up'}).replyId,'first');
  assert.equal(inputs.event({type:'nativeDelivery',inputId:sent.inputId,mode:'steer'}),null);
  const delivery=inputs.event({type:'nativeDelivery',inputId:sent.inputId,mode:'follow_up'});
  assert.notEqual(delivery.replyId,'first');
  assert.equal(inputs.event({type:'nativeDelivery',inputId:sent.inputId,mode:'follow_up'}),null);
  await assert.rejects(inputs.submit(command,async () => {}),/所属/);
  const after=await shared.commit(change(await shared.read(),s => {
    const c=s.chats[0],m=c.messages[0];
    m.status='done';delete m.pendingRunId;
    c.messages.push({id:delivery.questionId,parentId:m.id,role:'user',text:delivery.text,
      queuedFrom:sent.inputId,attachments:delivery.attachments},
      {id:delivery.replyId,parentId:delivery.questionId,role:'assistant',status:'pending',pendingRunId:'run'});
    c.headId=delivery.replyId;
  }),{source:1});
  assert.equal(after.chats[0].messages[0].queuedFollowup,undefined);
  await inputs.submit({type:'steer',replyId:delivery.replyId,text:'keep',images:[image]},async op => {sent=op;});
  const recovery={chatId:'step',mode:'steer',replyId:delivery.replyId,action:'restore',queueId:sent.inputId};
  await assert.rejects(shared.queue(recovery),/正在发送/);
  const restarted=new SharedConversations(file);
  const latest=(await restarted.read()).chats[0].messages.at(-1);
  assert.equal(latest.status,'cancelled');
  assert.equal(latest.queuedSteer.text,'keep');
  await restarted.queue(recovery);
  const saved=(await restarted.read()).chats[0];
  assert.equal(saved.messages.at(-1).queuedSteer,undefined);
  assert.equal(saved.draft,'keep');
  assert.equal((await file.loadImage(saved.draftFiles[0])).dataUrl,image.dataUrl);
});

test('simultaneous windows retain edits, draft images, branches and main selection after restart', async t => {
  const {file,shared,data} = await setup(t,[chat('a'),chat('b')]);
  const a = change(data,s => {
    s.chats[0].draft = '草稿 A';
    s.chats[0].draftFiles = [image]; s.modelDefaults.codex = {model:'A'};
  });
  const b = change(data,s => {
    s.selected = 'b'; s.chats[1].draft = '草稿 B'; s.modelDefaults.qwen = {model:'B'};
  });
  await Promise.all([shared.commit(a,{source:1,primary:true}),shared.commit(b,{source:2,primary:false})]);
  const again = new SharedConversations(file);
  const saved = await again.read();
  assert.equal(saved.selected,'a');
  assert.deepEqual(saved.modelDefaults,{codex:{model:'A'},qwen:{model:'B'}});
  assert.deepEqual(saved.chats.map(c=>c.draft),['草稿 A','草稿 B']);
  const reference = saved.chats[0].draftFiles[0];
  assert.ok(reference.imageHash); assert.ok(!reference.dataUrl);
  assert.equal((await file.loadImage(reference)).dataUrl,image.dataUrl);
  const answer = change(saved,s => {
    const c = s.chats[0];c.messages.push({id:'q',parentId:null,role:'user',text:'附件',attachments:c.draftFiles});
    c.headId='q'; delete c.draftFiles;
  });
  const rename = change(saved,s=> {s.chats[0].title = '改名';});
  await Promise.all([again.commit(rename,{source:2}),again.commit(answer,{source:1})]);
  const combined = (await again.read()).chats[0];
  assert.equal(combined.title,'改名');
  assert.equal((await file.loadImage(combined.messages[0].attachments[0])).dataUrl,image.dataUrl);
  assert.equal(combined.headId,'q');
});

test('concurrent edits to the same draft preserve both versions, and stale writes cannot resurrect deletion', async t => {
  const {shared,data} = await setup(t,[chat('a'),chat('b')]);
  await shared.commit(change(data,s=> {s.chats[0].draft = '左边';}),{source:1});
  await shared.commit(change(data,s=> {s.chats[0].draft = '右边';}),{source:2});
  const both = await shared.read();
  assert.deepEqual(both.chats.filter(c=>c.draft).map(c=>c.draft).sort(),['右边','左边']);
  await shared.commit(change(both,s=> {s.chats = s.chats.filter(c=>c.id!=='a');}),{source:1});
  await shared.commit(change(data,s=> {s.chats[0].draft='过时';}),{source:2});
  await shared.commit(diff({...data,chats:[]},data),{source:2});
  assert.ok(!(await shared.read()).chats.some(c=>c.id==='a'));
});

test('a conflicting workspace draft survives renderer rebase and host commits without inheriting a folder',async t=>{
  for (const mode of ['copy','git']) for (const renderer of [false,true]) {
    const marker={mode,id:'original-binding',...(mode==='git' && {base:'a'.repeat(40)})};
    const child={...chat('child'),harness:'qwen',projectId:'project',cwd:'/original',threadWorkspace:marker,
      messages:[{id:'q',role:'user',text:'task',parentId:null}],headId:'q',archived:true,pinned:true,
      displaySource:{chatId:'source'},draft:'base'};
    const {shared,file,data}=await setup(t,[child]);
    const disk=await shared.commit(change(data,s=>{
      const c=s.chats[0];
      c.draft='peer';c.draftFiles=[image];c.draftAssistant={id:'peer-only'};
    }),{source:1});
    const later=change(data,s=>{s.chats[0].draft='local';});
    const patch=renderer ? diff(disk,rebase(disk,later,new Map(),{recoverDraft:c=>recoverDraft(c,'recovered')})) : later;
    const saved=await shared.commit(patch,{source:2});
    const original=saved.chats.find(c=>c.id==='child');
    const recovered=saved.chats.find(c=>c.id!=='child');
    assert.equal(original.draft,'local');
    assert.deepEqual(original.threadWorkspace,marker);
    assert.equal(original.draftFiles,undefined);
    assert.equal(original.draftAssistant,undefined);
    assert.deepEqual(recovered.threadWorkspace,{mode,unavailable:true});
    assert.equal(recovered.cwd,'');
    assert.equal(recovered.projectId,'project');
    assert.equal(recovered.headId,null);
    assert.equal(recovered.archived,false);
    assert.equal(recovered.pinned,false);
    assert.equal(recovered.displaySource,undefined);
    assert.deepEqual(recovered.messages,[]);
    assert.equal(recovered.draft,'peer');
    assert.equal(recovered.draftAssistant.id,'peer-only');
    await shared.commit(change(saved,s=>{s.chats.find(c=>c.id===recovered.id).draft+=' amended';}),{source:2});
    const cold=new SharedConversations(file);
    const restored=(await cold.read()).chats.find(c=>c.id===recovered.id);
    assert.equal(restored.draft,'peer amended');
    assert.deepEqual(restored.threadWorkspace,{mode,unavailable:true});
    assert.equal((await file.loadImage(restored.draftFiles[0])).dataUrl,image.dataUrl);
    await assert.rejects(cold.reserve({chatId:restored.id,runId:'must-not-run'},2),/工作副本不可用/);
  }
});

test('attachment-only edits in a separate workspace stay with the text the editor actually saw',async t=>{
  const {shared,data}=await setup(t,[{...chat('child'),threadWorkspace:{mode:'copy',id:'binding'},draft:'base'}]);
  await shared.commit(change(data,s=>{s.chats[0].draft='peer';}),{source:1});
  const saved=await shared.commit(change(data,s=>{s.chats[0].draftFiles=[image];}),{source:2});
  assert.equal(saved.chats.find(c=>c.id==='child').draft,'base');
  assert.equal(saved.chats.find(c=>c.id==='child').draftFiles.length,1);
  assert.equal(saved.chats.find(c=>c.id!=='child').draft,'peer');
  assert.equal(saved.chats.find(c=>c.id!=='child').draftFiles,undefined);
});

test('disabled history cannot restore an old workspace draft through conflict metadata',async t=>{
  const {shared,data}=await setup(t,[{...chat('child'),threadWorkspace:{mode:'git',id:'binding'},draft:'old'}]);
  await shared.commit(change(data,s=>{s.chats[0].draft='saved';}),{source:1});
  const patch=change(data,s=>{s.chats[0].draft='not saved';s.chats[0].draftFiles=[image];});
  const {PrivacyData}=require('./privacy.cjs');
  const filtered=PrivacyData.prototype.historyPatch.call({prefs:{historyEnabled:false},shared},patch,2);
  const saved=await shared.commit(filtered,{source:2});
  assert.deepEqual(saved.chats.map(c=>c.draft),['saved']);
  assert.equal(saved.chats[0].draftFiles,undefined);
});

test('renderer conflict recovery grants no binding and cannot be promoted into a runnable chat',async t=>{
  const {shared,data}=await setup(t,[chat('plain')]);
  const copy={...chat('saved'),cwd:'',draft:'note',threadWorkspace:{mode:'copy',unavailable:true}};
  for (const tamper of [
    c=>{c.threadWorkspace.id='live';},c=>{c.threadWorkspace.base='commit';},c=>{c.threadWorkspace.mode='bogus';},
    c=>{delete c.threadWorkspace.unavailable;},c=>{c.cwd='/old';},c=>{c.messages.push({id:'m',role:'user'});},
  ]) await assert.rejects(shared.commit(change(data,s=>{
    const added=structuredClone(copy);tamper(added);s.chats.push(added);
  }),{source:1}),/工作副本/);
  const saved=await shared.commit(change(data,s=>s.chats.push(copy)),{source:1});
  for (const tamper of [c=>{delete c.threadWorkspace;},c=>{c.threadWorkspace={mode:'git',id:'live'};},c=>{c.cwd='/old';}])
    await assert.rejects(shared.commit(change(saved,s=>tamper(s.chats.find(c=>c.id==='saved'))),{source:1}),/工作副本|工作目录/);
  const regular={...chat('plain'),draft:'unsent',archived:true,pinned:true,cwd:'/normal'};
  const ordinary=recoverDraft(regular,'new');
  assert.equal(ordinary.threadWorkspace,undefined);
  assert.equal(ordinary.cwd,regular.cwd);
  assert.equal(ordinary.archived,true);
  assert.equal(recoverDraft(regular,'new',true).archived,false);
});

test('the composer recovers a workspace draft only after explicit confirmation, without sending or losing material',async ()=>{
  const source=await fs.readFile(require.resolve('../renderer/app.js'),'utf8');
  const functions=['createChat','routeSettings','renderDraftRecovery','recoverWorkspaceDraft','confirmOriginalProject']
    .map(name=>{
      const start=source.indexOf('function '+name+'(');
      assert.notEqual(start,-1);
      return source.slice(start,source.indexOf('\n}',start)+2);
    }).join('\n');
  const draft={...chat('recovered'),projectId:'p',threadWorkspace:{mode:'git',unavailable:true},cwd:'',
    harness:'qwen',model:'custom',draft:'unsent',draftAssistant:{id:'chosen'}};
  const project={id:'p',directory:'/current'};
  const pendingFiles=new Map([[draft.id,[image,{kind:'text',projectContext:{key:'material:1'}}]]]);
  const state={chats:[draft],selected:draft.id};
  const dom={previewHandoff:{before:el=>{dom[el.id]=el;}}};
  const notices=[],writes=[];
  let actions;
  const renderer={structuredClone,CognixStateSync:require('../renderer/conversation-sync.js'),window:{},
    uiText:zh=>zh,ready:true,state,uid:()=> 'new',pendingFiles,files:c=>pendingFiles.get(c.id) || [],
    projectFor:c=>c.projectId===project.id ? project : null,selected:()=>state.chats.find(c=>c.id===state.selected),
    $:id=>dom[id],jobsFor:()=>[],reservations:new Set(),activeIn:()=>false,notice:text=>notices.push(text),
    button:(label,cls,click)=>({click,setAttribute(){}}),element:()=>({append:(...buttons)=>{actions=buttons;}}),
    openModal:(label,draw)=>draw({append(){}}),closeModal(){},
    openChat:id=>{state.selected=id;},save:immediate=>writes.push(immediate)};
  require('node:vm').runInNewContext(functions,renderer);
  renderer.renderDraftRecovery(draft);
  const control=dom.recoverWorkspaceDraft;
  assert.equal(control.hidden,false);
  control.click();
  actions[0].click();
  assert.equal(state.chats.length,1);
  control.click();
  draft.draft='changed by peer';
  actions[1].click();
  assert.equal(notices.length,1);
  control.click();
  project.directory='/moved';
  actions[1].click();
  assert.equal(notices.length,2);
  control.click();
  renderer.window.CognixPrivacy={settings:{historyEnabled:false}};
  actions[1].click();
  assert.equal(notices.length,3);
  assert.equal(state.chats.length,1);
  assert.deepEqual(writes,[]);
  renderer.window.CognixPrivacy.settings.historyEnabled=true;
  control.click();
  actions[1].click();
  const next=renderer.selected();
  assert.equal(next.id,'new');
  assert.equal(next.cwd,'/moved');
  assert.equal(next.threadWorkspace,undefined);
  assert.equal(next.messages.length,0);
  assert.equal(next.draft,draft.draft);
  assert.equal(next.model,draft.model);
  assert.deepEqual(next.draftAssistant,draft.draftAssistant);
  assert.deepEqual(pendingFiles.get(next.id),pendingFiles.get(draft.id));
  assert.notEqual(pendingFiles.get(next.id),pendingFiles.get(draft.id));
  assert.deepEqual(writes,[true]);
  renderer.renderDraftRecovery(next);
  assert.equal(control.hidden,true);
});

test('typing while a draft image is being committed preserves one draft with the verified blob', async t => {
  const {shared,data} = await setup(t,[chat('quick')]);
  const sent = structuredClone(data);
  const draft = sent.chats[0];
  draft.draft = '第一版';draft.draftFiles = [{...image,projectContext:{key:'material:1'}}];
  const disk = await shared.commit(diff(data,sent),{source:1});
  const saved = disk.chats[0].draftFiles;
  const images = await acknowledgedDraftImages(draft.draftFiles,saved);
  const later = change(sent,s => {s.chats[0].draft = '第二版';});
  const options = {recoverDraft:c => ({...c,id:'recovered'})};
  const next = rebase(disk,later,images,options);
  assert.deepEqual(next.chats.map(c => c.draft),['第二版']);
  assert.deepEqual(next.chats[0].draftFiles,saved);
  assert.deepEqual(asReferences(draft.draftFiles,images),saved);
  const changedSource = [{...draft.draftFiles[0],projectContext:{key:'material:2'}}];
  assert.notDeepEqual(asReferences(changedSource,images),saved);
});

test('a peer replacing an image with another of the same name, dimensions and size still produces a recoverable conflict', async t => {
  const {shared,data} = await setup(t,[chat('quick')]);
  const png = payload => ({...image,dataUrl:'data:image/png;base64,'+payload});
  const first = png('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGPkFpFjwAaYsIoOWgkANiMATWcHw3kAAAAASUVORK5CYII=');
  const second = png('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGPkEZFjwAaYsIoOWgkANuoATp2Jx3kAAAAASUVORK5CYII=');
  const sent = structuredClone(data);
  sent.chats[0].draft = '原文';sent.chats[0].draftFiles=[first];
  const ack = await shared.commit(diff(data,sent),{source:1});
  const disk = await shared.commit(change(ack,s => {s.chats[0].draftFiles=[second];}),{source:2});
  assert.notEqual(disk.chats[0].draftFiles[0].imageHash,ack.chats[0].draftFiles[0].imageHash);
  const imgs = await acknowledgedDraftImages([first],disk.chats[0].draftFiles);
  assert.equal(imgs.size,0);
  assert.notDeepEqual(asReferences([first],imgs),disk.chats[0].draftFiles);
  const later = change(sent,s => {s.chats[0].draft='修改文字';s.chats[0].draftFiles=[];});
  const merged = rebase(disk,later,imgs,{recoverDraft:c=>({...c,id:'recovered'})});
  assert.deepEqual(merged.chats.map(c=>c.draft),['原文','修改文字']);
  assert.deepEqual(merged.chats[0].draftFiles,disk.chats[0].draftFiles);
  assert.deepEqual(merged.chats[1].draftFiles,[]);
});

test('one generating owner per chat, stale heads refused, peer refresh preserves live status and restart repairs interrupted turns', async t => {
  const {file,shared,data} = await setup(t,[chat('a'),chat('b')]);
  await shared.reserve({chatId:'a',runId:'r1',headId:null},11);
  assert.ok(shared.hasOwner(11)); assert.ok(shared.owned('r1',11,'a')); assert.ok(!shared.owned('r1',12,'a'));
  await assert.rejects(shared.reserve({chatId:'a',runId:'r2',headId:null},12));
  await shared.reserve({chatId:'b',runId:'r3',headId:null},12);
  await assert.rejects(shared.commit(change(data,s=> {s.chats.shift();}),{source:12}));
  await shared.commit(change(data,s => {
    s.chats[0].headId = 'reply';
    s.chats[0].messages.push({id:'reply',role:'assistant',parentId:null,text:'部分',status:'pending',pendingRunId:'r1'});
  }),{source:11});
  assert.equal((await shared.read()).chats[0].messages[0].status,'pending');
  const staleHead = change(data,s=> {s.chats[0].headId='old-version';});
  await shared.commit(staleHead,{source:12});
  assert.equal((await shared.read()).chats[0].headId,'reply');
  shared.requestCancel('r1'); assert.ok(shared.wasCancelled('r1')); assert.ok(!shared.wasCancelled('r3'));
  const cold = new SharedConversations(file);
  assert.equal((await cold.read()).chats[0].messages[0].status,'cancelled');
  await shared.interrupt(11);
  assert.ok(!shared.hasOwner(11)); assert.ok(shared.hasOwner(12));
  await assert.rejects(shared.reserve({chatId:'a',runId:'r4',headId:null},12));
  await shared.reserve({chatId:'a',runId:'r4',headId:'reply'},12);
  assert.ok(!shared.release('r4',11));
  assert.ok(shared.release('r4',12));
});

test('over-limit concurrent save preserves both durable state and its image ownership', async t => {
  const {shared,data,file} = await setup(t,[chat('a')]);
  const oversized = change(data,s=> {s.chats[0].draft = 'x'.repeat(32 * 1024 * 1024);s.chats[0].draftFiles = [image];});
  await assert.rejects(shared.commit(oversized,{source:1}),/32 MB/);
  assert.equal((await shared.read()).chats[0].draft,'');
  assert.deepEqual(await file.read(),data);
  await assert.rejects(fs.readdir(file.directory),{code:'ENOENT'});
  await shared.commit(change(data,s=> {s.chats[0].draft='可重试';}),{source:1});
  assert.equal((await file.read()).chats[0].draft,'可重试');
});

test('a queued follow-up is persisted and consumed only with its next durable turn', async t => {
  const {file,shared,data} = await setup(t,[chat('a')]);
  await shared.reserve({chatId:'a',runId:'run1',headId:null},11);
  const pending = await shared.commit(change(data,s => {
    const c = s.chats[0]; c.headId = 'reply';
    c.messages.push({id:'reply',role:'assistant',status:'pending',pendingRunId:'run1',canSteer:true,
      timeline:[{kind:'approval',status:'waiting'},{kind:'tool',status:'running'}]});
  }),{source:11});
  const add = {chatId:'a',replyId:'reply',action:'add',text:'稍后继续'};
  const attempts = await Promise.allSettled([shared.queue(add),shared.queue(add)]);
  assert.deepEqual(attempts.map(a => a.status),['fulfilled','rejected']);
  const {id} = attempts[0].value;
  const persisted = await file.read();
  assert.equal(persisted.chats[0].messages[0].queuedFollowup.text,add.text);
  const cold = await new SharedConversations(file).read();
  assert.equal(cold.chats[0].messages[0].queuedFollowup.id,id);
  assert.equal(cold.chats[0].messages[0].timeline[0].outcome,'expired');
  assert.equal(cold.chats[0].messages[0].timeline[1].status,'closed');

  // The owner still has a pre-queue baseline when its final reply arrives.
  const completed = await shared.commit(change(pending,s => {
    const m = s.chats[0].messages[0]; m.status = 'done'; delete m.pendingRunId;
  }),{source:11});
  assert.equal(completed.chats[0].messages[0].queuedFollowup.id,id);
  shared.release('run1',11,id);
  assert.equal(shared.hasOwner(11),true);
  await assert.rejects(shared.reserve({chatId:'a',runId:'other',headId:'reply',queueId:'stale'},12));
  await shared.reserve({chatId:'a',runId:'run2',headId:'reply',queueId:id},11);
  await assert.rejects(shared.queue({...add,action:'remove',queueId:id}),/正在发送/);
  const starting = await shared.commit(change(completed,s => {
    s.chats[0].messages.push({id:'q2',parentId:'reply',role:'user',queuedFrom:id,text:add.text},
      {id:'r2',parentId:'q2',role:'assistant',status:'pending',pendingRunId:'run2'});
    s.chats[0].headId = 'r2';
  }),{source:11});
  assert.equal(starting.chats[0].messages[0].queuedFollowup.id,id);
  shared.leases.get('a').desktopQueue = true;
  const next = await shared.commit(change(starting,s => {s.chats[0].messages[2].desktopQueue=true;}),{source:11});
  assert.equal(next.chats[0].messages[0].queuedFollowup,undefined);
  shared.release('run2',11); shared.finishQueue(id,11);
  assert.equal(shared.hasOwner(11),false);
  assert.equal((await file.read()).chats[0].messages.filter(m => m.queuedFrom === id).length,1);
});

test('moving a desktop draft to a queue is atomic and stopped or failed drafts restore bytes once', async t => {
  for (const outcome of ['cancelled','error']) {
    const {file,shared}=await setup(t,[{...chat('a'),harness:'codex',draft:'next',draftFiles:[image]}]);
    await shared.reserve({chatId:'a',runId:'run',headId:null},1);
    const pending=await shared.commit(change(await shared.read(),s=>{
      const c=s.chats[0];c.headId='reply';
      c.messages.push({id:'reply',role:'assistant',status:'pending',pendingRunId:'run',desktopQueue:true});
    }),{source:1});
    const scope={chatId:'a',replyId:'reply'};
    const draft={text:'next',files:pending.chats[0].draftFiles};
    await assert.rejects(shared.queue({...scope,action:'add',text:draft.text,draft}),/当前轮次或草稿/);
    shared.leases.get('a').desktopQueue = true;
    await assert.rejects(shared.queue({...scope,action:'add',text:'stale',draft:{...draft,text:'stale'}}),/草稿已更改/);
    const queued=await shared.queue({...scope,action:'add',text:draft.text,draft});
    const stored=await shared.read();
    assert.equal(stored.chats[0].draft,'');assert.equal(stored.chats[0].draftFiles,undefined);
    assert.deepEqual(queued.attachments,draft.files);
    const restore={...scope,action:'restore',queueId:queued.id};
    await assert.rejects(shared.queue(restore),/正在发送/);
    await shared.commit(change(stored,s=>{
      const c=s.chats[0];c.draft='keep this';c.messages[0].status=outcome;delete c.messages[0].pendingRunId;
    }),{source:1});
    await shared.release('run',1);
    const recovered=new SharedConversations(file);
    await recovered.queue(restore);
    await assert.rejects(recovered.queue(restore),/排队消息已变化/);
    const saved=(await file.read()).chats[0];
    assert.equal(saved.draft,'keep this\nnext');
    assert.equal(saved.messages[0].queuedFollowup,undefined);
    assert.equal((await file.loadImage(saved.draftFiles[0])).dataUrl,image.dataUrl);
  }
});

test('a pending tip fork stops a second window from extending the source until its clone is ready',async t=>{
  const {shared}=await setup(t,[chat('source'),chat('target')]);
  await shared.reserve({runId:'fork',chatId:'target'},1);
  shared.leases.get('target').forkSource='source';
  const next={runId:'next',chatId:'source'};
  await assert.rejects(shared.reserve(next,2),/另一个窗口/);
  await shared.release('fork',1);
  assert.ok(await shared.reserve(next,2));
});
