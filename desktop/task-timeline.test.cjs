'use strict';

const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');
const {randomUUID} = require('node:crypto');
const {diff,rebase} = require('../renderer/conversation-sync.js');
const Turn = require('../renderer/conversation-turn.js');
const application = readFileSync(path.join(__dirname,'../renderer/tasks.js'),'utf8');
function loadTasks(dependencies={}) {
  const bindings={window:{},uid:randomUUID,CognixConversationTurn:Turn,...dependencies};
  return vm.compileFunction(application+'\nreturn CognixTasks;',Object.keys(bindings))(...Object.values(bindings));
}
const {goalOperation,subagents} = loadTasks();
const {waiting} = Turn;
const record = (reply,event) => Boolean(Turn.apply({harness:reply.harness},{id:'run',reply},{runId:'run',...event})?.activity);
const nativeFollowup = (chat,reply,event,runId) => Turn.apply(chat,{id:runId,reply},{runId,...event})?.reply;

test('review summaries are keyed to the persisted source turn across branch redraws', async () => {
  const chat={id:'source',cwd:'/project',projectId:'team'}, message={id:'original',reviewId:'run'};
  const calls=[];
  const tasks=loadTasks({window:{displayOrigin:()=>({chat,message})},api:{workbench:{
    review:async (context,op)=>calls.push([{...context},{...op}]),
  }}});
  for (let i=0;i<2;i++) await tasks.changeSummary({id:'branch'},{id:'display',inherited:true,reviewId:'run'});
  assert.deepEqual(calls,[[{chatId:'source',cwd:'/project',projectId:'team'},{type:'summary',runId:'run'}]]);
});

test('subagents are deduplicated across operations and keep native outcomes when a turn ends', () => {
  const reply={status:'pending'};
  const agentStep=(id,agents) => record(reply,{type:'step',id,kind:'subtask',status:'done',agents});
  agentStep('spawn',[{id:'first',status:'running'},{id:'other',status:'running'}]);
  agentStep('wait',[{id:'first',status:'done'},{id:'failed',status:'error'},{id:'stopped',status:'cancelled'}]);
  agentStep('close',[{id:'first',status:'closed'}]);
  for (let i=0;i<160;i++) record(reply,{type:'status',text:'progress '+i});
  assert.deepEqual(Array.from(subagents(reply),agent=>agent.status),['done','running','error','cancelled']);
  record(reply,{type:'done'});
  reply.status='done';
  assert.deepEqual(Array.from(subagents(reply),agent=>agent.status),['done','closed','error','cancelled']);
});

test('per-reply updates merge steps, preserve actual decisions and expire outstanding work', () => {
  const a={status:'pending'},b={status:'pending'};
  record(a,{type:'capabilities',steer:true});
  record(a,{type:'step',id:'compile',kind:'tool',title:'构建',status:'running'});
  record(a,{type:'step',id:'compile',kind:'tool',title:'构建',detail:'完成',status:'done'});
  record(b,{type:'request',requestId:'1',kind:'approval',title:'读取文件',detail:'x.txt'});
  record(a,{type:'request',requestId:'1',kind:'approval',title:'读取文件',detail:'y.txt'});
  record(a,{type:'requestResolved',requestId:'1',outcome:'deny'});
  record(a,{type:'request',requestId:'2',kind:'question',title:'输入',questions:[{id:'secret',question:'口令',isSecret:true}]});
  record(a,{type:'requestResolved',requestId:'2',outcome:'answer',answers:{secret:'PRIVATE_INPUT'}});
  record(a,{type:'done'});
  assert.equal(a.timeline.filter(item=>item.id==='step:compile').length,1);
  assert.equal(a.timeline[0].detail,'完成');
  assert.equal(a.timeline[1].outcome,'deny');assert.equal(a.timeline[2].outcome,'answer');
  assert.equal(a.canSteer,undefined);assert.equal(JSON.stringify(a).includes('PRIVATE_INPUT'),false);
  assert.equal(waiting(b).length,1);
  record(b,{type:'cancelled'});b.status='cancelled';
  assert.equal(waiting(b).length,0);assert.equal(b.timeline[0].outcome,'expired');
});

test('activity history retains an outstanding approval when the record limit is reached', () => {
  const reply = {status:'pending'};
  record(reply,{type:'request',requestId:'active',kind:'approval',title:'批准',detail:'实际请求范围'});
  for (let i=0;i<200;i++) record(reply,{type:'status',text:'progress '+i});
  assert.ok(reply.timeline.length <= 140);
  assert.ok(reply.omittedSteps>0);assert.equal(waiting(reply)[0].detail,'实际请求范围');
});

test('late and repeated approval events cannot re-open a request or overwrite its result', () => {
  const reply = {status:'pending'};
  const request = id => ({type:'request',requestId:id,kind:'approval',title:'Fixture',decisions:['allow','deny']});
  const resolve = (id,outcome) => ({type:'requestResolved',requestId:id,outcome});
  record(reply,resolve('early','expired'));
  assert.equal(record(reply,request('early')),false);
  record(reply,request('duplicate'));
  assert.equal(record(reply,{...request('duplicate'),decisions:['allowSession']}),false);
  assert.deepEqual(waiting(reply)[0].decisions,['allow','deny']);
  record(reply,resolve('duplicate','deny'));
  assert.equal(record(reply,resolve('duplicate','allow')),false);
  assert.equal(record(reply,request('duplicate')),false);
  assert.equal(reply.timeline[0].outcome,'deny');
  record(reply,request('pending'));
  record(reply,{type:'cancelled'});
  assert.equal(record(reply,resolve('pending','allow')),false);
  assert.equal(record(reply,request('after-cancel')),false);
  assert.equal(reply.timeline.at(-1).outcome,'expired');
  assert.equal(waiting(reply).length,0);
});

test('the composer and task pane use only the decisions sent with the request', () => {
  const context = {window:{},uiText:text=>text};
  vm.runInNewContext(readFileSync(path.join(__dirname,'../renderer/approval.js'),'utf8'),context);
  const {approvalActions,decisionLabel} = context.window.CognixApproval;
  const approval = {operation:'command',session:'command'};
  assert.deepEqual(Array.from(approvalActions({approval,decisions:['allow','cancel']})),['cancel','allow']);
  assert.deepEqual(Array.from(approvalActions({approval,decisions:['allowSession']})),['allowSession']);
  assert.deepEqual(Array.from(approvalActions({approval})),[]);
  assert.equal(decisionLabel({approval},'cancel'),'拒绝并停止本轮');
  assert.equal(decisionLabel({extensionMethod:'confirm'},'cancel'),'取消请求');
});

test('only full Qwen goal commands select a goal operation, and stopping a process preserves its last native state', () => {
  assert.equal(goalOperation('/goal'),'status');
  assert.equal(goalOperation('/goal pause'),'pause');
  assert.equal(goalOperation('/goal build the index'),'set');
  assert.equal(goalOperation('Discuss /goal pause'),null);
  const reply={status:'pending'};
  record(reply,{type:'step',id:'qwen-goal',kind:'plan',status:'running',goalRecorded:true,title:'Qwen 持续目标 · 进行中'});
  record(reply,{type:'cancelled'});
  assert.equal(reply.timeline[0].status,'reported');
});

test('Step receipt alone does not create a follow-up; delivery moves the lease and separates model, tool and review history', () => {
  const first={id:'first',parentId:'original',role:'assistant',text:'first answer',status:'pending',pendingRunId:'proc',
    harness:'stepcode',providerId:'local',providerRevision:'r1',taskWorkspace:'workspace',model:'vision',
    queuedFollowup:{id:'input',mode:'native',text:'next'},research:{mode:'search',actions:[{id:'prior lookup'}]}};
  const chat={headId:first.id,messages:[first]};
  record(first,{type:'capabilities',nativeQueue:true,followUp:true,steer:true,controlImages:true});
  record(first,{type:'step',id:'one',kind:'tool',title:'search',status:'done'});
  record(first,{type:'nativeQueued',inputId:'input',mode:'follow_up'});
  assert.equal(chat.messages.length,1);
  const event={type:'nativeDelivery',mode:'follow_up',inputId:'input',originalReplyId:first.id,questionId:'nextQ',replyId:'nextA',
    text:'next',attachments:[{kind:'image',imageHash:'abcdef',name:'photo.png'}],previousResult:{reviewId:'first-review'}};
  const next=nativeFollowup(chat,first,event,'proc');
  assert.deepEqual(chat.messages.map(m=>m.id),['first','nextQ','nextA']);
  assert.equal(first.queuedFollowup,undefined);assert.equal(first.status,'done');assert.equal(first.pendingRunId,undefined);
  assert.equal(first.text,'first answer');assert.equal(first.reviewId,'first-review');assert.equal(first.canSteer,undefined);
  const question=chat.messages[1];assert.equal(question.queuedFrom,'input');assert.equal(question.parentId,first.id);
  assert.equal(question.attachments[0].imageHash,'abcdef');
  assert.equal(next.pendingRunId,'proc');assert.equal(next.parentId,question.id);assert.equal(next.canSteer,true);
  assert.equal(next.text,'');assert.equal(next.timeline.length,0);assert.equal(next.reviewId,undefined);assert.equal(next.research.actions.length,0);
  assert.equal(next.providerRevision,'r1');assert.equal(chat.headId,next.id);
  assert.equal(nativeFollowup(chat,first,event,'proc'),undefined);
  assert.equal(nativeFollowup(chat,next,{...event,inputId:'wrong'},'proc'),undefined);
  assert.equal(chat.messages.length,3);
});

test('extension editor originals and answers stay out of the timeline; accepted guidance keeps one receipt per delivery', () => {
  const reply={id:'reply',status:'pending'};
  record(reply,{type:'request',requestId:'edit',kind:'question',extensionMethod:'editor',decisions:['answer','cancel'],requiresPrefill:true,
    ephemeralValues:{value:'PRIVATE_ORIGINAL'},questions:[{id:'value',question:'Edit',multiline:true,initialValue:'PRIVATE_ORIGINAL'}]});
  assert.equal(reply.timeline[0].requiresPrefill,true);assert.equal(reply.timeline[0].questions[0].multiline,true);
  record(reply,{type:'requestResolved',requestId:'edit',outcome:'cancel',answers:{value:'PRIVATE_ANSWER'}});
  assert.doesNotMatch(JSON.stringify(reply),/PRIVATE_/);
  assert.equal(reply.timeline[0].outcome,'cancel');
  const event={type:'nativeDelivery',mode:'steer',text:'focus',inputId:'one',attachments:[{kind:'image',name:'guide.png'}]};
  record(reply,event);record(reply,event);
  const steps=reply.timeline.filter(item => item.kind==='steer');
  assert.equal(steps.length,1);assert.equal(steps[0].id,'native:one');assert.equal(steps[0].attachments[0].name,'guide.png');
});

test('Step cannot queue before it identifies its protocol, while one-shot and other harnesses retain the desktop queue', () => {
  const elements=new Map();
  const $=id=>{if (!elements.has(id)) elements.set(id,{dataset:{}});return elements.get(id);};
  const tasks=loadTasks({$,document:{activeElement:null},stoppingRuns:new Set(),files:()=>[],jobsFor:()=>[],uiText:text=>text,
    window:{CognixExtensions:{activeAssistant:chat=>chat.draftAssistant}}});
  const reply={id:'reply',status:'pending',harness:'stepcode'},running={id:'run',reply};
  const chat={id:'chat',harness:'stepcode',draft:'next',messages:[reply]};
  tasks.composer(chat,running);assert.equal($('queueFollowup').hidden,true);assert.equal($('steerTurn').hidden,true);
  record(reply,{type:'capabilities',desktopQueue:true});tasks.composer(chat,running);
  assert.equal($('queueFollowup').hidden,true);
  record(reply,{type:'capabilities',nativeQueue:false,steer:false});tasks.composer(chat,running);
  assert.equal($('queueFollowup').hidden,false);assert.equal($('queueFollowup').dataset.native,'false');assert.equal($('steerTurn').hidden,true);
  record(reply,{type:'capabilities',nativeQueue:true,steer:true,followUp:true});tasks.composer(chat,running);
  assert.equal($('queueFollowup').dataset.native,'true');assert.equal($('steerTurn').hidden,false);
  record(reply,{type:'done'});assert.equal(reply.nativeQueue,undefined);
  chat.harness=reply.harness='qwen';reply.status='pending';tasks.composer(chat,running);
  assert.equal($('queueFollowup').hidden,true);
  record(reply,{type:'capabilities',desktopQueue:true});tasks.composer(chat,running);
  assert.equal($('queueFollowup').hidden,false);
  chat.draftAssistant={name:'reader'};tasks.composer(chat,running);
  assert.ok($('queueFollowup').disabled);assert.equal($('controlMaterialHint').hidden,false);
  assert.equal(chat.draft,'next');
});

test('an in-flight peer refresh preserves the owner’s undurable delivery, newer question, assistant text and independent peer draft', () => {
  const first={id:'a1',role:'assistant',status:'pending',text:'first answer',timeline:[],pendingRunId:'run',
    harness:'stepcode',nativeQueue:true,canFollowUp:true,queuedFollowup:{id:'n1',text:'next',mode:'native'}};
  const before={chats:[{id:'c',messages:[first],headId:first.id,draft:''}]},latest=structuredClone(before);
  const [chat]=latest.chats;
  const next=nativeFollowup(chat,chat.messages[0],{type:'nativeDelivery',mode:'follow_up',inputId:'n1',
    originalReplyId:'a1',questionId:'q2',replyId:'a2',text:'next'},'run');
  next.text='early second answer bytes';
  const disk=structuredClone(before);disk.chats[0].draft='peer draft';
  const [result]=rebase(disk,diff(before,latest),new Map()).chats;
  assert.equal(result.headId,'a2');assert.equal(result.draft,'peer draft');
  assert.deepEqual(result.messages.map(m=>[m.id,m.text]),[['a1','first answer'],['q2','next'],['a2','early second answer bytes']]);
  assert.equal(result.messages[0].pendingRunId,undefined);assert.equal(result.messages[2].pendingRunId,'run');
});
